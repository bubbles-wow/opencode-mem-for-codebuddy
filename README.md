# opencode-mem-bridge

把 opencode-mem 3.x 的共享记忆库接入 CodeBuddy（MCP + Hooks）。所有读写经本机 `/api/v2/*` HTTP API，不直连 Turso 数据库文件。

## 前提

- opencode-mem 3.x WebServer 运行在 `127.0.0.1:4747`（鉴权 token 读 `~/.opencode-mem/.auth-token`）
- 自动注入的范围与条数读取 `~/.config/opencode/opencode-mem.jsonc` 的 `memory.defaultScope`、`chatMessage.recallScope`、`chatMessage.maxMemories`；AI 主动调用 `memory_search` 不传 `scope` 时可跨项目检索

## 安装

```bash
codebuddy plugin add <本目录> --scope user
codebuddy plugin enable opencode-mem-bridge@local-...
```

然后在 CodeBuddy 执行 `/reload-plugins` 或新开会话。

## 组成

- `.codebuddy-plugin/plugin.json`：插件清单
- `.mcp.json`：`memory_search`、`memory_add`、`memory_list`、`memory_tags`
- `hooks/hooks.json`：`SessionStart` / `UserPromptSubmit` 注入记忆，`SessionEnd` 启动分离进程做摘要
- `scripts/hooks.mjs`：注入与后台派发（`OPENCODE_MEM_INTERNAL=1` 哨兵防递归）
- `scripts/memory-mcp.mjs`：stdio MCP 桥接与配置解析
- `scripts/summarize.mjs`：用 CodeBuddy 小模型生成统一格式摘要后调用 `memory_add`，带 `--no-session-persistence` 不保留总结会话；失败回退原文摘录
- `scripts/selftest.mjs`：只读自测（不写记忆库）

## 可选环境变量

- `OPENCODE_MEM_URL`：覆盖默认 `http://127.0.0.1:4747`
- `CODEBUDDY_SMALL_FAST_MODEL`：覆盖摘要模型（默认 `hy4.1-flash`）
- 摘要日志：`~/.opencode-mem/codebuddy-summary.log`
