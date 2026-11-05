#!/usr/bin/env node
// Flow sidebar: renders the state file the flow extension writes, plus live token/cost
// from each session file. Runs in its own multiplexer pane; exits when the state file goes.
// Usage: node sidebar.mjs <state.json> [--once]
import { existsSync, readFileSync, statSync } from "node:fs";

const [file, flag] = process.argv.slice(2);
const once = flag === "--once";
const E = (c) => (s) => `\x1b[${c}m${s}\x1b[0m`;
const dim = E(2), bold = E(1), green = E(32), red = E(31), yellow = E(33), cyan = E(36);
const usageCache = new Map(); // path -> { size, since, tokens, cost, model }

function usageOf(path, since) {
  if (!path || !existsSync(path)) return { tokens: 0, cost: 0, model: "" };
  const size = statSync(path).size;
  const hit = usageCache.get(path);
  if (hit && hit.size === size && hit.since === since) return hit;
  let tokens = 0, cost = 0, model = "";
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (Date.parse(e.timestamp) < since) continue;
    const u = e.type === "usage" ? e.usage : e.type === "message" && e.message?.role === "assistant" ? e.message.usage : undefined;
    if (e.type === "message" && e.message?.model) model = e.message.model;
    if (!u) continue;
    tokens += u.totalTokens ?? 0;
    cost += u.cost?.total ?? 0;
  }
  const v = { size, since, tokens, cost, model };
  usageCache.set(path, v);
  return v;
}

const fmtT = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n}`);
const fmtD = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); const m = Math.floor(s / 60); return m ? `${m}m${String(s % 60).padStart(2, "0")}s` : `${s}s`; };
const short = (m) => (m || "").replace(/^claude-/, "").replace(/-\d[\d-]*$/, "");
const cut = (s, w) => (s.length > w ? s.slice(0, Math.max(0, w - 1)) + "…" : s);

function wrap(text, w, max) {
  const out = [];
  let line = "";
  for (const word of text.replace(/\s+/g, " ").trim().split(" ")) {
    if ((line + " " + word).trim().length > w) { out.push(line); line = word; } else line = (line + " " + word).trim();
  }
  if (line) out.push(line);
  if (out.length > max) { out.length = max; out[max - 1] = cut(out[max - 1] + "…", w); }
  return out;
}

function render(s) {
  const w = Math.max(24, (process.stdout.columns || 40) - 2);
  const now = Date.now();
  const end = s.done ? Math.max(...s.runs.map((r) => r.endedAt ?? now)) : now;
  const L = [];
  const phaseColor = s.done ? green : s.phase.startsWith("blocked") ? red : yellow;
  L.push(`${bold(cyan("FLOW"))} ${phaseColor("▸ " + s.phase)}`);
  L.push(dim(`${fmtD(end - s.startedAt)} · review rounds ${s.rounds}/${s.maxRounds}`));
  L.push("");
  for (const l of wrap(s.task, w, 4)) L.push(l);
  L.push("");
  L.push(bold("AGENTS"));
  let tok = 0, usd = 0;
  if (!s.runs.length) L.push(dim("  none yet"));
  for (const r of s.runs) {
    const u = usageOf(r.sessionFile, s.startedAt);
    tok += u.tokens; usd += u.cost;
    const icon = r.status === "running" ? yellow("●") : r.status === "done" ? green("✓") : red("✗");
    const runs = r.runs > 1 ? `×${r.runs}` : "";
    L.push(`${icon} ${cut(`${r.name}${runs}`, w - 2)}`);
    L.push(dim(`  ${short(u.model) || r.agent.replace(/^flow-/, "")} · ${fmtD((r.endedAt ?? now) - r.startedAt)} · ${fmtT(u.tokens)} · $${u.cost.toFixed(2)}`));
  }
  const o = usageOf(s.orchestratorSession, s.startedAt);
  L.push("");
  L.push(`${bold("ORCHESTRATOR")} ${dim(short(o.model))}`);
  L.push(dim(`  ${fmtT(o.tokens)} · $${o.cost.toFixed(2)}`));
  L.push(`${bold("TOTAL")} ${fmtT(tok + o.tokens)} · ${bold("$" + (usd + o.cost).toFixed(2))}`);
  L.push("");
  const g = (ok, label) => (ok ? green("✓ ") : dim("· ")) + label;
  L.push(bold("GATES"));
  L.push(`${g(s.scoutDone, "scout")}  ${g(s.builtSinceReview || s.approved, "built")}`);
  L.push(`${g(s.approved, "approved")}  ${g(s.done, "committed")}`);
  if (s.note) { L.push(""); for (const l of wrap("! " + s.note, w, 4)) L.push(red(l)); }
  return L.map((l) => " " + l).join("\n");
}

function tick() {
  if (!file || !existsSync(file)) { process.stdout.write("\x1b[?25h"); process.exit(0); }
  let s;
  try { s = JSON.parse(readFileSync(file, "utf8")); } catch { return; } // mid-write; next tick
  process.stdout.write((once ? "" : "\x1b[H\x1b[2J") + render(s) + "\n");
}

if (once) tick();
else {
  process.stdout.write("\x1b[?25l");
  process.on("SIGINT", () => { process.stdout.write("\x1b[?25h"); process.exit(0); });
  tick();
  setInterval(tick, 1000);
}
