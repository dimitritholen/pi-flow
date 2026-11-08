// Pure flow state machine: which subagent may run next, and what a result changes.
// No pi imports, so `node --test state.test.ts` runs it directly.

export type Kind = "scout" | "designer" | "builder" | "e2e" | "reviewer" | "git" | "other";

export interface Run {
  sessionFile: string;
  name: string;
  agent: string;
  kind: Kind;
  status: "running" | "done" | "failed";
  startedAt: number;
  endedAt?: number;
  runs: number;
}

export interface FlowState {
  task: string;
  startedAt: number;
  orchestratorSession?: string;
  maxRounds: number;
  rounds: number; // reviewer verdicts that said CHANGES
  scoutDone: boolean;
  builtSinceReview: boolean;
  approved: boolean;
  done: boolean;
  note?: string;
  runs: Run[];
}

export const MAX_ROUNDS = 3;

export function kindOf(agent?: string): Kind {
  if (!agent) return "other";
  if (agent === "flow-scout") return "scout";
  if (agent === "flow-designer") return "designer";
  if (agent.startsWith("flow-builder")) return "builder";
  if (agent === "flow-e2e") return "e2e";
  if (agent === "flow-reviewer") return "reviewer";
  if (agent === "flow-git") return "git";
  return "other";
}

/** Model from settings.json `flow.agents.<agent>.model`, or undefined to keep the agent's frontmatter default. */
export function modelFor(settings: unknown, agent?: string): string | undefined {
  if (!agent) return;
  const m = (settings as { flow?: { agents?: Record<string, { model?: unknown }> } } | undefined)?.flow?.agents?.[agent]?.model;
  return typeof m === "string" && m.trim() ? m.trim() : undefined;
}

/** Copy of settings with flow.agents.<agent>.model set, or removed when model is undefined. Other keys stay untouched. */
export function withModel(settings: Record<string, any>, agent: string, model?: string): Record<string, any> {
  const flow = { ...(settings.flow ?? {}) };
  const agents = { ...(flow.agents ?? {}) };
  const entry = { ...(agents[agent] ?? {}) };
  if (model) entry.model = model; else delete entry.model;
  if (Object.keys(entry).length) agents[agent] = entry; else delete agents[agent];
  if (Object.keys(agents).length) flow.agents = agents; else delete flow.agents;
  const out = { ...settings };
  if (Object.keys(flow).length) out.flow = flow; else delete out.flow;
  return out;
}

export function newState(task: string, now: number, orchestratorSession?: string): FlowState {
  return {
    task, startedAt: now, orchestratorSession, maxRounds: MAX_ROUNDS, rounds: 0,
    scoutDone: false, builtSinceReview: false, approved: false, done: false, runs: [],
  };
}

const busy = (s: FlowState, k: Kind) => s.runs.some((r) => r.kind === k && r.status === "running");

/** Reason to refuse starting (or resuming) an agent of this kind, or undefined when allowed. */
export function gate(s: FlowState, kind: Kind): string | undefined {
  if (s.done) return "this flow is done.";
  switch (kind) {
    case "designer":
      if (!s.scoutDone) return "wait until flow-scout has finished; give the designer its findings.";
      if (s.approved) return "the reviewer approved; start flow-git to commit.";
      if (busy(s, "builder") || busy(s, "reviewer")) return "wait for the running agents; design comes before building.";
      return;
    case "builder":
      if (!s.scoutDone) return "wait until flow-scout has finished and write the brief from its findings.";
      if (busy(s, "designer")) return "wait for flow-designer's spec and put it in the brief.";
      if (s.approved) return "the reviewer approved; start flow-git to commit.";
      if (busy(s, "reviewer")) return "a review is running; wait for its verdict.";
      if (busy(s, "e2e")) return "the e2e test is running on the current build; wait for its report.";
      if (s.rounds >= s.maxRounds)
        return `the reviewer rejected ${s.rounds} times. Stop and ask the user how to proceed (they can run /flow continue).`;
      return;
    case "e2e":
      if (s.approved) return "the reviewer approved; start flow-git to commit.";
      if (busy(s, "builder")) return "builders are still running; test once all of them have finished.";
      if (busy(s, "reviewer")) return "a review is running; wait for its verdict.";
      if (busy(s, "e2e")) return "an e2e test is already running.";
      if (!s.builtSinceReview) return "nothing new to test: a builder has to finish first.";
      return;
    case "reviewer":
      if (busy(s, "builder")) return "builders are still running; wait until all of them have finished.";
      if (busy(s, "e2e")) return "the e2e test is still running; give its report to the reviewer.";
      if (busy(s, "reviewer")) return "a review is already running.";
      if (!s.builtSinceReview) return "nothing new to review: a builder has to finish first.";
      return;
    case "git":
      if (!s.approved) return "no approval yet: the reviewer must end with VERDICT: APPROVED.";
      if (busy(s, "builder") || busy(s, "git")) return "wait for the running agents to finish.";
      return;
    default:
      return;
  }
}

export function onStart(s: FlowState, r: { sessionFile: string; name: string; agent?: string; kind?: Kind; now: number }) {
  const existing = s.runs.find((x) => x.sessionFile === r.sessionFile);
  if (existing) {
    Object.assign(existing, { status: "running", startedAt: r.now, endedAt: undefined, runs: existing.runs + 1 });
    return;
  }
  const agent = r.agent ?? "";
  s.runs.push({
    sessionFile: r.sessionFile, name: r.name, agent, kind: r.kind ?? kindOf(agent),
    status: "running", startedAt: r.now, runs: 1,
  });
}

/** The last VERDICT line wins, so an example quoted earlier in the review does not count. */
export function verdictOf(text: string): "APPROVED" | "CHANGES" | undefined {
  const all = [...text.matchAll(/VERDICT:\s*\**\s*(APPROVED|CHANGES)/gi)];
  return all.length ? (all[all.length - 1][1].toUpperCase() as "APPROVED" | "CHANGES") : undefined;
}

export function onResult(s: FlowState, r: { sessionFile?: string; name?: string; exitCode?: number; content: string; now: number }) {
  const run = s.runs.find((x) => (r.sessionFile && x.sessionFile === r.sessionFile) || (!r.sessionFile && x.name === r.name && x.status === "running"));
  if (!run) return;
  const ok = (r.exitCode ?? 0) === 0;
  run.status = ok ? "done" : "failed";
  run.endedAt = r.now;
  if (!ok) { s.note = `${run.name} failed (exit ${r.exitCode}).`; return; }
  s.note = undefined;
  if (run.kind === "scout") s.scoutDone = true;
  if (run.kind === "builder") s.builtSinceReview = true;
  if (run.kind === "git") s.done = true;
  if (run.kind === "reviewer") {
    const v = verdictOf(r.content);
    if (v === "APPROVED") s.approved = true;
    else if (v === "CHANGES") { s.rounds++; s.builtSinceReview = false; }
    else s.note = "the reviewer gave no VERDICT line; run the review again.";
  }
}

export function phaseOf(s: FlowState): string {
  if (s.done) return "done";
  if (busy(s, "git")) return "commit";
  if (s.approved) return "approved, commit next";
  if (busy(s, "reviewer")) return `review ${s.rounds + 1}/${s.maxRounds}`;
  if (busy(s, "e2e")) return "e2e test";
  if (busy(s, "builder")) return s.rounds ? `fix ${s.rounds}/${s.maxRounds}` : "build";
  if (busy(s, "scout")) return "scout";
  if (busy(s, "designer")) return "design";
  if (s.rounds >= s.maxRounds) return "blocked: ask the user";
  if (!s.scoutDone) return "scout";
  if (s.builtSinceReview) return "review next";
  return s.rounds ? "fix next" : "brief";
}

/** Compact status for the widget under the editor: agents, then gates and rounds, then the note if any. */
export function summaryOf(s: FlowState): string[] {
  const icon = (r: Run) => (r.status === "running" ? "●" : r.status === "done" ? "✓" : "✗");
  const agents = s.runs.map((r) => `${icon(r)} ${r.name}${r.runs > 1 ? `×${r.runs}` : ""}`).join("  ") || "none yet";
  const g = (ok: boolean, label: string) => (ok ? "✓" : "·") + label;
  const gates = [g(s.scoutDone, "scout"), g(s.builtSinceReview || s.approved, "built"), g(s.approved, "approved"), g(s.done, "committed")];
  const lines = [`agents ${agents}`, `gates ${gates.join(" ")} · rounds ${s.rounds}/${s.maxRounds}`];
  if (s.note) lines.push(`! ${s.note}`);
  return lines;
}

/** Whether a child pi process should get MCP: when its --tools allowlist (if any) includes codemode or names an MCP tool.
 * Naming `mcp__<server>__<tool>` grants that tool alone: without codemode in the list, no other MCP tool is reachable. */
export function wantsMcp(argv: string[]): boolean {
  const i = argv.findIndex((a) => a === "--tools" || a.startsWith("--tools="));
  if (i < 0) return true; // no allowlist: the child has every tool, like the parent
  const list = (argv[i].startsWith("--tools=") ? argv[i].slice(8) : argv[i + 1] ?? "").split(",").map((t) => t.trim());
  return list.includes("codemode") || list.some((t) => t.startsWith("mcp__"));
}

/** Copy of pi-interactive-subagents' config with `path` in subagentExtensions, or undefined when it is there already. */
export function withChildExtension(config: Record<string, any>, path: string): Record<string, any> | undefined {
  const list: unknown[] = Array.isArray(config.subagentExtensions) ? config.subagentExtensions : [];
  if (list.includes(path)) return;
  return { ...config, subagentExtensions: [...list, path] };
}
