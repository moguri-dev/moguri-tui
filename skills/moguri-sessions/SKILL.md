---
name: moguri-sessions
description: Start Moguri sessions, send them prompts, wait until they finish or need input, and read their results from the moguri CLI or its MCP tools. Use when work should be handed to a Moguri worker, also in its own worktree.
---

# Driving Moguri sessions

Moguri runs coding sessions on this computer. The `moguri` CLI lets you start one, prompt it, wait for it and read what it said. Every command prints one JSON document on stdout and has a stable exit code, so never parse prose or scrape the terminal UI.

## First: read the contract

```sh
moguri agent-context
```

It prints the projects (`id`, `name`, `path`), the current sessions, every command with its input schema, the exit codes and the JSON Schema of every output. Check `contract` is `1`. If the command fails, Moguri is not running or not installed: tell the user instead of retrying.

## The loop

```sh
# 1. Start a worker in a project, in its own worktree, with its first prompt.
moguri sessions create --project PROJECT_ID --workspace-mode worktree "Fix the failing date parser test and open a PR." --json
# -> .session.id

# 2. Block until it settles. Exit code says how.
moguri sessions wait --session SESSION_ID --timeout 1800 --json
# -> .session.state, .result.text (the worker's last message)

# 3. Follow up in the same session, then wait again.
moguri sessions send --session SESSION_ID "Also add a regression test." --json
```

Long prompt: pass `-` and pipe it on stdin (`printf '%s' "$PROMPT" | moguri sessions send --session ID - --json`).

Other commands: `sessions status --session ID` (state and latest result now, no waiting), `sessions ls [--project ID] [--all]`, `sessions attach --session ID` (JSON lines: each new message and state change until it settles).

## Exit codes

| Code | Meaning | What to do |
| --- | --- | --- |
| 0 | Done: `wait` saw the session finish | Read `.result.text` |
| 10 | The session needs input | Read `.session.needs`. A `question` can be answered with `sessions send`. An `approval` is the user's to give: tell them, do not work around it. |
| 11 | The session failed | Read `.session.error` and `.result` |
| 12 | `wait` timed out; the session is still running | Wait again, or report progress |
| 13 | The user stopped the session | Do not restart it unasked |
| 2 | Wrong usage | Fix the command from `agent-context` |
| 3 | Unknown session or project | List again |
| 1 | Anything else | `.error.code` and `.error.message` |

A failure is JSON too: `{ "schema": "moguri.error/v1", "error": { "code", "message" } }`.

## Rules

- Sessions get the model, autonomy, Env and budget the user set. No command changes them, approves a tool call, or touches credentials or settings. Do not look for one.
- `--workspace-mode worktree` gives a worker its own worktree and branch; `.session.workspace.path` says where. Use it whenever two workers could touch the same repository.
- `sessions send` refuses (`draft_in_use`) when the user has unsent text in that session. Do not retry; pick another session or ask.
- One `wait` per session at a time is enough. Prefer `wait` over polling `status`.

## As MCP tools

`moguri agent-mcp` serves the same operations over stdio: `moguri_agent_context`, `moguri_sessions_ls`, `moguri_sessions_create`, `moguri_sessions_send`, `moguri_sessions_wait`, `moguri_sessions_status`. Each returns the same JSON document plus `exitCode` in `structuredContent`.

```json
{ "mcpServers": { "moguri-sessions": { "command": "moguri", "args": ["agent-mcp"] } } }
```
