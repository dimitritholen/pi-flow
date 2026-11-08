// Loaded into subagent sessions (via pi-interactive-subagents' subagentExtensions, which pi-flow keeps set).
// Those children start with --no-extensions, which also turns off pi's built-in MCP and codemode, so a flow
// agent could not reach MCP servers such as computer-use. This brings both back, but only where they can be used: a child
// whose --tools allowlist leaves out `codemode` would only pay the MCP server startups for nothing.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createCodemodeExtension, createMcpExtension } from "@earendil-works/pi-coding-agent";
import { wantsMcp } from "./flow/state.ts";

export default function childMcp(pi: ExtensionAPI) {
  if (!wantsMcp(process.argv)) return;
  createMcpExtension()(pi);
  createCodemodeExtension()(pi);
}
