import { test } from "node:test";
import assert from "node:assert/strict";
import { gate, modelFor, newState, withModel, onResult, onStart, phaseOf, summaryOf, verdictOf, wantsMcp, withChildExtension } from "./state.ts";

test("full happy path and the gates on the way", () => {
  const s = newState("t", 0);
  assert.ok(gate(s, "builder"), "no builder before the scout");
  onStart(s, { sessionFile: "a", name: "scout", agent: "flow-scout", now: 1 });
  onResult(s, { sessionFile: "a", exitCode: 0, content: "found", now: 2 });
  assert.equal(gate(s, "reviewer") !== undefined, true, "nothing to review yet");
  assert.equal(gate(s, "builder"), undefined);
  onStart(s, { sessionFile: "b", name: "build", agent: "flow-builder-opus", now: 3 });
  assert.ok(gate(s, "reviewer"), "builder still running");
  assert.ok(gate(s, "git"), "no approval");
  onResult(s, { sessionFile: "b", exitCode: 0, content: "done", now: 4 });
  onStart(s, { sessionFile: "c", name: "review", agent: "flow-reviewer", now: 5 });
  onResult(s, { sessionFile: "c", exitCode: 0, content: "1. bug\nVERDICT: CHANGES", now: 6 });
  assert.equal(s.rounds, 1);
  assert.ok(gate(s, "reviewer"), "fix first");
  onStart(s, { sessionFile: "b", name: "build", now: 7 }); // resume keeps kind
  assert.equal(s.runs.find((r) => r.sessionFile === "b")!.runs, 2);
  onResult(s, { sessionFile: "b", exitCode: 0, content: "fixed", now: 8 });
  onStart(s, { sessionFile: "c", name: "review", now: 9 });
  onResult(s, { sessionFile: "c", exitCode: 0, content: "VERDICT: APPROVED", now: 10 });
  assert.ok(gate(s, "builder"), "no building after approval");
  assert.equal(gate(s, "git"), undefined);
  onStart(s, { sessionFile: "d", name: "git", agent: "flow-git", now: 11 });
  onResult(s, { sessionFile: "d", exitCode: 0, content: "abc123", now: 12 });
  assert.equal(phaseOf(s), "done");
});

test("designer runs after the scout and holds the builder", () => {
  const s = newState("t", 0);
  assert.ok(gate(s, "designer"), "no design before the scout");
  onStart(s, { sessionFile: "a", name: "scout", agent: "flow-scout", now: 1 });
  onResult(s, { sessionFile: "a", exitCode: 0, content: "found", now: 2 });
  assert.equal(gate(s, "designer"), undefined);
  onStart(s, { sessionFile: "d", name: "design", agent: "flow-designer", now: 3 });
  assert.equal(phaseOf(s), "design");
  assert.ok(gate(s, "builder"), "builder waits for the spec");
  onResult(s, { sessionFile: "d", exitCode: 0, content: "spec", now: 4 });
  assert.equal(gate(s, "builder"), undefined);
});

test("e2e runs after the builders and holds builder and reviewer", () => {
  const s = newState("t", 0);
  onStart(s, { sessionFile: "a", name: "scout", agent: "flow-scout", now: 1 });
  onResult(s, { sessionFile: "a", exitCode: 0, content: "found", now: 2 });
  assert.ok(gate(s, "e2e"), "nothing built yet");
  onStart(s, { sessionFile: "b", name: "build", agent: "flow-builder-opus", now: 3 });
  assert.ok(gate(s, "e2e"), "builder still running");
  onResult(s, { sessionFile: "b", exitCode: 0, content: "done", now: 4 });
  assert.equal(gate(s, "e2e"), undefined);
  onStart(s, { sessionFile: "e", name: "e2e", agent: "flow-e2e", now: 5 });
  assert.equal(phaseOf(s), "e2e test");
  assert.ok(gate(s, "reviewer"), "review waits for the e2e report");
  assert.ok(gate(s, "builder"), "no building under a running test");
  assert.ok(gate(s, "e2e"), "one e2e at a time");
  onResult(s, { sessionFile: "e", exitCode: 0, content: "report", now: 6 });
  assert.equal(gate(s, "reviewer"), undefined);
  onStart(s, { sessionFile: "c", name: "review", agent: "flow-reviewer", now: 7 });
  onResult(s, { sessionFile: "c", exitCode: 0, content: "VERDICT: CHANGES", now: 8 });
  assert.ok(gate(s, "e2e"), "retest only after the fix");
  onStart(s, { sessionFile: "b", name: "build", now: 9 });
  onResult(s, { sessionFile: "b", exitCode: 0, content: "fixed", now: 10 });
  assert.equal(gate(s, "e2e"), undefined, "retest the fix");
});

test("round limit blocks the builder", () => {
  const s = newState("t", 0);
  s.scoutDone = true;
  s.rounds = s.maxRounds;
  assert.match(gate(s, "builder")!, /ask the user/);
  s.maxRounds += 3;
  assert.equal(gate(s, "builder"), undefined);
});

test("last verdict wins", () => {
  assert.equal(verdictOf("e.g. VERDICT: APPROVED ...\n\nVERDICT: **CHANGES**"), "CHANGES");
  assert.equal(verdictOf("no verdict"), undefined);
});

test("failed agent does not advance", () => {
  const s = newState("t", 0);
  onStart(s, { sessionFile: "a", name: "scout", agent: "flow-scout", now: 1 });
  onResult(s, { sessionFile: "a", exitCode: 1, content: "", now: 2 });
  assert.equal(s.scoutDone, false);
});

test("modelFor reads flow.agents.<agent>.model from settings", () => {
  const settings = { flow: { agents: { "flow-reviewer": { model: " openrouter/openai/gpt-6.1-sol " }, "flow-scout": { model: "" } } } };
  assert.equal(modelFor(settings, "flow-reviewer"), "openrouter/openai/gpt-6.1-sol");
  assert.equal(modelFor(settings, "flow-scout"), undefined, "empty keeps the default");
  assert.equal(modelFor(settings, "flow-git"), undefined, "unlisted keeps the default");
  assert.equal(modelFor({}, "flow-reviewer"), undefined);
  assert.equal(modelFor(undefined, "flow-reviewer"), undefined);
  assert.equal(modelFor({ flow: { agents: { "flow-git": { model: 42 } } } }, "flow-git"), undefined, "non-string ignored");
  assert.equal(modelFor(settings, undefined), undefined);
});

test("withModel sets and clears one agent's model and leaves the rest alone", () => {
  const base = { theme: "x", flow: { agents: { "flow-git": { model: "a/b" } } } };
  const set = withModel(base, "flow-reviewer", "c/d");
  assert.deepEqual(set, { theme: "x", flow: { agents: { "flow-git": { model: "a/b" }, "flow-reviewer": { model: "c/d" } } } });
  assert.deepEqual(base.flow.agents, { "flow-git": { model: "a/b" } }, "input not mutated");
  assert.deepEqual(withModel(set, "flow-reviewer", undefined), base);
  assert.deepEqual(withModel(base, "flow-git", undefined), { theme: "x" }, "empty flow key removed");
  assert.deepEqual(withModel({}, "flow-scout", undefined), {});
});

test("wantsMcp: only children whose tool allowlist names codemode or an MCP tool, or that have no allowlist", () => {
  assert.equal(wantsMcp(["node", "pi", "--no-extensions"]), true);
  assert.equal(wantsMcp(["node", "pi", "--tools", "read,bash,caller_ping"]), false);
  assert.equal(wantsMcp(["node", "pi", "--tools", "read, bash,codemode"]), true);
  assert.equal(wantsMcp(["node", "pi", "--tools=read,codemode"]), true);
  assert.equal(wantsMcp(["node", "pi", "--tools"]), false);
  assert.equal(wantsMcp(["node", "pi", "--tools", "read,mcp__wake__journey"]), true); // a named MCP tool, no codemode
});

test("withChildExtension adds the path once and keeps other config", () => {
  const c = { herdrMode: "tab", subagentExtensions: ["/a.ts"] };
  assert.deepEqual(withChildExtension(c, "/b.ts"), { herdrMode: "tab", subagentExtensions: ["/a.ts", "/b.ts"] });
  assert.equal(withChildExtension({ subagentExtensions: ["/b.ts"] }, "/b.ts"), undefined);
  assert.deepEqual(withChildExtension({}, "/b.ts"), { subagentExtensions: ["/b.ts"] });
});

test("summary is compact and tracks agents and gates", () => {
  const s = newState("t", 0);
  assert.deepEqual(summaryOf(s), ["agents none yet", "gates ·scout ·built ·approved ·committed · rounds 0/3"]);
  onStart(s, { sessionFile: "a", name: "scout", agent: "flow-scout", now: 1 });
  onResult(s, { sessionFile: "a", exitCode: 0, content: "found", now: 2 });
  onStart(s, { sessionFile: "b", name: "build", agent: "flow-builder-opus", now: 3 });
  assert.deepEqual(summaryOf(s), ["agents ✓ scout  ● build", "gates ✓scout ·built ·approved ·committed · rounds 0/3"]);
});
