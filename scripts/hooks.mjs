#!/usr/bin/env node
// CodeBuddy hooks bridge: inject shared memories on prompt/start, capture on session end.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { memorySearch, currentProjectTag, readAutoRecallConfig } from "./memory-mcp.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

function log(msg) {
  process.stderr.write(`[opencode-mem hook] ${msg}\n`);
}

function textOf(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((v) => (typeof v === "string" ? v : v?.text || "")).filter(Boolean).join(" ").trim();
  }
  if (value && typeof value === "object") {
    return typeof value.text === "string" ? value.text : typeof value.content === "string" ? value.content : "";
  }
  return "";
}

export function readTranscript(p) {
  if (!p || !fs.existsSync(p)) return [];
  const lines = fs.readFileSync(p, "utf8").split(/\r?\n/).filter(Boolean);
  const out = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      const role = obj.type || obj.message?.role || "";
      const text = textOf(obj.message?.content ?? obj.content ?? obj.prompt);
      if (text && (role === "user" || role === "assistant")) out.push({ role, text });
    } catch {
      // skip non-JSON lines
    }
  }
  return out;
}

async function inject(input) {
  const event = input.hook_event_name;
  const query = event === "UserPromptSubmit" ? input.prompt : "项目背景 约定 偏好 决策";
  if (!query || !query.trim()) return { continue: true };
  const cfg = readAutoRecallConfig();
  const cwd = input.cwd || process.cwd();
  const tag = cfg.scope === "project" ? await currentProjectTag(cwd) : undefined;
  if (cfg.scope === "project" && !tag) return { continue: true };
  const items = await memorySearch({ query: query.trim().slice(0, 500), limit: cfg.maxMemories, tag });
  const memories = (items || [])
    .filter((item) => item.type === "memory" && item.content)
    .slice(0, cfg.maxMemories)
    .map((item) => `- ${String(item.content).replace(/\s+/g, " ").slice(0, 300)}`);
  if (memories.length === 0) return { continue: true };
  return {
    continue: true,
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: `共享记忆（opencode-mem）：\n${memories.join("\n")}`,
    },
  };
}

function capture(input) {
  if (!input.transcript_path) return { continue: true };
  const cwd = input.cwd || process.cwd();
  spawn(process.execPath, [path.join(SCRIPT_DIR, "summarize.mjs")], {
    cwd,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      OPENCODE_MEM_INTERNAL: "1",
      OPENCODE_MEM_TRANSCRIPT: input.transcript_path,
      OPENCODE_MEM_CWD: cwd,
    },
  }).unref();
  return { continue: true };
}

async function main() {
  // Detached summarizer and its CodeBuddy child session must not re-enter hooks.
  if (process.env.OPENCODE_MEM_INTERNAL === "1") {
    process.stdout.write('{"continue":true}\n');
    return;
  }
  let raw = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) raw += chunk;
  const input = raw.trim() ? JSON.parse(raw) : {};
  const event = input.hook_event_name;
  let result = { continue: true };
  if (event === "SessionStart" || event === "UserPromptSubmit") {
    result = await inject(input);
  } else if (event === "SessionEnd") {
    result = capture(input);
  }
  process.stdout.write(JSON.stringify(result) + "\n");
}

if (import.meta.main) {
  main().catch((err) => {
    log(String(err?.message || err));
    process.stdout.write('{"continue":true}\n');
  });
}
