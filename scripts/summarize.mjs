#!/usr/bin/env node
// Detached background job: summarise a CodeBuddy transcript with a small model, then addMemory.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { memoryAdd } from "./memory-mcp.mjs";
import { readTranscript } from "./hooks.mjs";

const LOG = path.join(os.homedir(), ".opencode-mem", "codebuddy-summary.log");
const SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["title", "summary", "tags"],
});

function log(msg) {
  fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`);
}

function cliEntry() {
  if (process.env.CODEBUDDY_CLI_JS && fs.existsSync(process.env.CODEBUDDY_CLI_JS)) {
    return process.env.CODEBUDDY_CLI_JS;
  }
  const candidate = path.join(
    path.dirname(process.execPath),
    "node_modules",
    "@tencent-ai",
    "codebuddy-code",
    "bin",
    "codebuddy"
  );
  return fs.existsSync(candidate) ? candidate : null;
}

function summarise(excerpt, cli, model) {
  const prompt =
    "把下面的 CodeBuddy 会话片段提炼成一条可长期复用的记忆。要求：title 不超过 40 字；" +
    "summary 用中文 1~3 句，只写事实、决策、偏好或结论，去掉寒暄与临时调试；tags 给 2~5 个关键词。\n\n" +
    excerpt;
  const res = spawnSync(
    process.execPath,
    [cli, "-p", "--no-session-persistence", "--model", model, "--output-format", "json", "--json-schema", SCHEMA, prompt],
    {
      encoding: "utf8",
      timeout: 120000,
      env: { ...process.env, OPENCODE_MEM_INTERNAL: "1" },
    }
  );
  if (res.status !== 0) {
    log(`model exit=${res.status} err=${(res.stderr || "").slice(-300)}`);
    return null;
  }
  const stdout = (res.stdout || "").trim();
  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = stdout.split(/\r?\n/).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).at(-1);
  }
  const parsed = (Array.isArray(json) ? json.at(-1) : json)?.structured_output;
  return parsed?.summary ? parsed : null;
}

async function main() {
  const cwd = process.env.OPENCODE_MEM_CWD || process.cwd();
  const entries = readTranscript(process.env.OPENCODE_MEM_TRANSCRIPT);
  if (entries.length === 0) return;
  const excerpt = [
    ...entries.filter((e) => e.role === "user").slice(-2).map((e) => e.text),
    ...entries.filter((e) => e.role === "assistant").slice(-1).map((e) => e.text),
  ]
    .map((t) => t.slice(0, 500))
    .join("\n---\n")
    .slice(0, 2000);
  if (!excerpt.trim()) return;

  const cli = cliEntry();
  const model = process.env.CODEBUDDY_SMALL_FAST_MODEL || "hy4.1-flash";
  let content = `[CodeBuddy ${path.basename(cwd)}]\n${excerpt}`;
  let tags = ["codebuddy"];

  if (cli) {
    try {
      const s = summarise(excerpt, cli, model);
      if (s) {
        content = `[CodeBuddy ${path.basename(cwd)}] ${String(s.title || "会话摘要").slice(0, 60)}\n${String(s.summary).slice(0, 1200)}`;
        tags = [...new Set(["codebuddy", ...(s.tags || []).map((t) => String(t).slice(0, 40))])].slice(0, 8);
        log(`summarised by ${model}: ${content.slice(0, 120)}`);
      } else {
        log("model returned no structured_output; fell back to excerpt");
      }
    } catch (err) {
      log(`summary failed (${err?.message || err}); fell back to excerpt`);
    }
  } else {
    log("codebuddy CLI entry not found; fell back to excerpt");
  }

  const result = await memoryAdd({ content, scope: "project", tags });
  log(`added ${JSON.stringify(result)}`);
}

main().catch((err) => log(`fatal ${err?.stack || err}`));
