#!/usr/bin/env node
// Thin stdio MCP bridge to a running opencode-mem 3.x WebServer (/api/v2/*).
// Zero dependencies: all reads/writes go over HTTP, so this process never opens Turso files.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const BASE = (process.env.OPENCODE_MEM_URL || "http://127.0.0.1:4747").replace(/\/$/, "");
const TOKEN_FILE = path.join(os.homedir(), ".opencode-mem", ".auth-token");
const CONFIG_FILE = process.env.OPENCODE_MEM_CONFIG || path.join(os.homedir(), ".config", "opencode", "opencode-mem.jsonc");
const TAG_PREFIX = "opencode";

function getToken() {
  return fs.readFileSync(TOKEN_FILE, "utf8").trim();
}

function request(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      `${BASE}${urlPath}`,
      {
        method,
        headers: {
          "x-opencode-mem-token": getToken(),
          ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}),
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`Invalid JSON from ${urlPath}: ${text.slice(0, 200)}`));
          }
        });
      }
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

async function api(method, urlPath, body) {
  const res = await request(method, urlPath, body);
  if (!res || res.success !== true) throw new Error(res?.error || `${method} ${urlPath} failed`);
  return res.data;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function gitValue(key) {
  try {
    return execFileSync("git", ["config", key], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function userTag() {
  const email = gitValue("user.email");
  const name = gitValue("user.name");
  const id = email || name || process.env.USER || process.env.USERNAME || "anonymous";
  return TAG_PREFIX + "_user_" + sha256(id);
}

function normalize(p) {
  return path.resolve(p).toLowerCase().replace(/\\/g, "/");
}

// Strip JSONC comments without touching "//" inside string literals, then parse.
function parseJsonc(text) {
  let out = "";
  let inStr = false;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    const next = text[i + 1];
    if (inStr) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === quote) inStr = false;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = true;
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

// Mirrors chatMessage.recallScope / memory.defaultScope from src/memory/memory-recall.ts:25-29,242-243.
export function readAutoRecallConfig() {
  let file = CONFIG_FILE;
  try {
    if (!fs.existsSync(file)) file = file.replace(/\.jsonc$/, ".json");
    const cfg = parseJsonc(fs.readFileSync(file, "utf8"));
    const recallScope = cfg?.chatMessage?.recallScope ?? "default";
    const scope = recallScope === "default" ? (cfg?.memory?.defaultScope ?? "project") : recallScope;
    return { scope: scope === "all-projects" ? "all-projects" : "project", maxMemories: cfg?.chatMessage?.maxMemories ?? 3 };
  } catch {
    return { scope: "project", maxMemories: 3 };
  }
}

export async function currentProjectTag(cwd = process.cwd()) {
  const data = await api("GET", "/api/v2/tags");
  const target = normalize(cwd);
  const matches = (data?.project || [])
    .filter((t) => t.projectPath && (target === normalize(t.projectPath) || target.startsWith(normalize(t.projectPath) + "/")))
    .sort((a, b) => b.projectPath.length - a.projectPath.length);
  return matches[0]?.tag || null;
}

export async function resolveProjectTag(cwd = process.cwd(), scope = "project") {
  if (scope === "user") return userTag();
  return (await currentProjectTag(cwd)) || userTag();
}

export async function memorySearch({ query, limit = 5, scope, tag }) {
  if (!query) throw new Error("query is required");
  const params = new URLSearchParams({ q: query, pageSize: String(limit) });
  if (tag) params.set("tag", tag);
  else if (scope === "project" || scope === "user") params.set("tag", await resolveProjectTag(process.cwd(), scope));
  const data = await api("GET", `/api/v2/search?${params}`);
  return data.items || [];
}

export async function memoryAdd({ content, scope = "project", tags }) {
  if (!content) throw new Error("content is required");
  const containerTag = await resolveProjectTag(process.cwd(), scope);
  return api("POST", "/api/v2/memories", {
    content,
    containerTag,
    tags: Array.isArray(tags) ? tags : undefined,
    projectPath: scope === "project" ? process.cwd() : undefined,
    projectName: scope === "project" ? path.basename(process.cwd()) : undefined,
  });
}

export async function memoryList({ scope, limit = 20 } = {}) {
  const params = new URLSearchParams({ pageSize: String(limit), includePrompts: "false" });
  if (scope === "project" || scope === "user") params.set("tag", await resolveProjectTag(process.cwd(), scope));
  return api("GET", `/api/v2/memories?${params}`);
}

const TOOLS = [
  {
    name: "memory_search",
    description: "语义检索 opencode-mem 共享记忆库（含 OpenCode 与 CodeBuddy 的记忆）。不传 scope 时跨全部项目检索。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词或自然语言问题" },
        limit: { type: "number", description: "返回条数，默认 5" },
        scope: { type: "string", enum: ["project", "user"], description: "限定当前项目或用户分片；省略则全局" },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_add",
    description: "写入一条记忆到共享记忆库，OpenCode 与 CodeBuddy 均可读。",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "记忆正文" },
        scope: { type: "string", enum: ["project", "user"], description: "写入当前项目分片或用户分片，默认 project" },
        tags: { type: "array", items: { type: "string" }, description: "可选标签" },
      },
      required: ["content"],
    },
  },
  {
    name: "memory_list",
    description: "按分页列出共享记忆。",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["project", "user"], description: "限定分片；省略则全部" },
        limit: { type: "number", description: "返回条数，默认 20" },
      },
    },
  },
  {
    name: "memory_tags",
    description: "列出记忆库中已有的项目与用户分片标签。",
    inputSchema: { type: "object", properties: {} },
  },
];

async function callTool(name, args = {}) {
  switch (name) {
    case "memory_search":
      return await memorySearch(args);
    case "memory_add":
      return await memoryAdd(args);
    case "memory_list":
      return await memoryList(args);
    case "memory_tags":
      return await api("GET", "/api/v2/tags");
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (!("id" in msg)) return;
  try {
    let result;
    if (method === "initialize") {
      result = {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "opencode-mem", version: "3.0.5" },
      };
    } else if (method === "ping") {
      result = {};
    } else if (method === "tools/list") {
      result = { tools: TOOLS };
    } else if (method === "tools/call") {
      const data = await callTool(params?.name, params?.arguments);
      result = { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    } else {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
      return;
    }
    send({ jsonrpc: "2.0", id, result });
  } catch (error) {
    if (method === "tools/call") {
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(error?.message || error) }], isError: true } });
    } else {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(error?.message || error) } });
    }
  }
}

if (import.meta.main) {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      try {
        void handle(JSON.parse(line));
      } catch {
        // ignore malformed lines
      }
    }
  });
}
