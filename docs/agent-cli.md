# Agent-operable CLI

Any coding agent (Claude Code, Codex, a Moguri session) can drive Moguri through a small, stable part of the `moguri` CLI: start a session, send it prompts, wait until it finishes or blocks, and read its result. The same operations exist as MCP tools, and a skill teaches an agent to use them.

```sh
moguri agent-context                       # the contract, projects and sessions, as JSON
moguri sessions create --project ID --workspace-mode worktree "PROMPT" --json
moguri sessions send --session ID [--delivery auto|steer|queue] "PROMPT" --json
moguri sessions wait --session ID [--timeout SECONDS] [--max-chars N] --json
moguri sessions status --session ID --json
moguri sessions ls [--project ID] [--all] --json
moguri sessions attach --session ID --json  # JSON lines until the session settles
moguri agent-mcp                           # the same operations as MCP tools (stdio)
moguri agent-skill [path]                  # print the skill, or where it is installed
```

`--json` is accepted everywhere and changes nothing: these commands only ever print JSON. A prompt given as `-` is read from stdin.

## Contract

- Every document carries `schema`, such as `moguri.sessions.wait/v1`. `moguri agent-context` embeds the JSON Schema of each one under `schemas`, the commands with their input schemas under `commands`, and the exit codes under `exitCodes`.
- Version 1 documents only gain optional meaning through a new version: a breaking change ships as `/v2` next to `/v1`, never as an edit. `tests/agent-cli.test.ts` pins the command names, exit codes and schema names, and validates real output against the schemas.
- A failure is `{ "schema": "moguri.error/v1", "error": { "code", "message" } }` on stdout with a non-zero exit.

| Exit | Meaning |
| --- | --- |
| 0 | Success. For `wait` and `attach`: the session finished (or is idle with nothing sent). |
| 1 | Failed for another reason; see `error.code`. |
| 2 | Wrong usage. |
| 3 | Unknown session or project. |
| 10 | The session needs input: a question, an approval or a reply. `session.needs` says which. |
| 11 | The session failed. |
| 12 | The wait timed out; the session is still running. |
| 13 | The session was stopped. |

Session states: `idle`, `queued`, `running`, `needs-input`, `finished`, `failed`, `stopped`, `archived`. `result` is the assistant's last message, clipped to `--max-chars` (default 20000) with `clipped: true` when cut.

## What an agent cannot do

The contract has no input for controls. A session created here gets the model, autonomy, Env and budget the user set; nothing here approves a tool call, saves a permission rule, or reads or changes credentials or settings. A session that needs an approval reports `needs-input` and waits for the user. Commands go through the profile's own service like any other client's, with the same policy checks and the same record. `agent-context` reports `caller.sessionId` from `MOGURI_SESSION_ID` when a Moguri session is the caller.

`sessions send` uses the session's shared draft, so it refuses with `draft_in_use` instead of replacing text the user left unsent.

## MCP

```json
{ "mcpServers": { "moguri-sessions": { "command": "moguri", "args": ["agent-mcp"] } } }
```

Tools: `moguri_agent_context`, `moguri_sessions_ls`, `moguri_sessions_create`, `moguri_sessions_send`, `moguri_sessions_wait`, `moguri_sessions_status`. Each result's text is the CLI's JSON document; `structuredContent` adds `exitCode`. Unknown arguments are refused. `attach` is CLI only. This server is separate from `moguri mcp --session ID`, the per-session gateway to the user's own MCP servers.

## Skill

`skills/moguri-sessions/SKILL.md` ships in the package. Install it where your agent reads skills, for example:

```sh
mkdir -p ~/.claude/skills/moguri-sessions && moguri agent-skill > ~/.claude/skills/moguri-sessions/SKILL.md
```
