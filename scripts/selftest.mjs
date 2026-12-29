// Read-only self-check for the CodeBuddy bridge. Does not write to the memory DB.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

const dir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const script = path.join(dir, "memory-mcp.mjs");
const hooks = path.join(dir, "hooks.mjs");

function rpc(lines) {
  const input = lines.map((m) => JSON.stringify(m)).join("\n") + "\n";
  const out = spawnSync(process.execPath, [script], { input, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim().split("\n").map((l) => JSON.parse(l));
}

const replies = rpc([
  { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_tags", arguments: {} } },
  { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "memory_search", arguments: { query: "问题", limit: 2 } } },
]);

assert.equal(replies.length, 4);
assert.equal(replies[0].result.serverInfo.name, "opencode-mem");
assert.deepEqual(replies[1].result.tools.map((t) => t.name), ["memory_search", "memory_add", "memory_list", "memory_tags"]);
assert.equal(replies[2].result.isError, undefined, replies[2].result.content[0].text);
assert.equal(replies[3].result.isError, undefined, replies[3].result.content[0].text);
const search = JSON.parse(replies[3].result.content[0].text);
assert.ok(Array.isArray(search));

const hookOut = spawnSync(process.execPath, [hooks], {
  input: JSON.stringify({ hook_event_name: "SessionStart", cwd: dir }),
  encoding: "utf8",
});
assert.equal(hookOut.status, 0, hookOut.stderr);
const hook = JSON.parse(hookOut.stdout.trim());
assert.equal(hook.continue, true);

console.log("OK: MCP initialize/tools/tags/search + SessionStart hook passed");
