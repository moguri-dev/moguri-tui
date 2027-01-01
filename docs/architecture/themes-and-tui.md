# Shared themes and terminal navigation

## Change contract

This user-requested slice extends the existing profile-owned appearance settings
and reworks the OpenTUI client. It does not add an agent backend, a global GitHub
inbox, a terminal emulator, model-control behavior or native execution authority.
OpenTUI core/React and React are reused under their MIT licenses. No dependencies
or franchise assets, characters, logos or copied interface text are added.

Ocean already provides the requested blue palette; Orchid remains its existing
violet palette. New presets cover pink, green-on-black terminal, aubergine, red,
monochrome, vaporwave and an original crystal-blue JRPG palette; D54 adds Amber
and moves every preset onto a neutral (untinted) base. Dark remains the
factory mode. Existing palette IDs, explicit modes and custom colors must survive
upgrade and restart unchanged. Desktop and TUI resolve the same SDK color tokens;
neither client owns a second theme preference store.

The current terminal presentation is
[compact and chat-first](https://github.com/moguri-dev/moguri-sdk/blob/main/docs/architecture/sdk-platform.md#compact-chat-first-terminal), replacing
the historical double-line menu frames and loading splash. A single-row header
and navigation leave room for conversation; the growing composer's accent rail
is the main visual landmark. Content and actual pending decisions take priority
over decoration. Terminal fonts remain user-owned.
Single-row metadata and session labels use OpenTUI's own truncation, not a
Moguri text-width/VT implementation. At 52 by 24, the actual Env/model and
autonomy/budget rows remain readable. Pending approvals/questions reserve
space for their real human controls, with a one-row editable composer and one
inline slash suggestion; expanded arguments/choices still use the existing
focused views. Secondary plan/estimate detail stays available through `/progress`.
When the model asks related questions together (D83), F6 shows them one at a
time with their choices, Other, Skip and Previous/Next, then a "Check your
answers" review whose Send all answers sends every answer at once. Each choice
is saved as an unsent draft through the SDK, so the desktop app shows the same
answers; the composer keeps queueing ordinary input and never answers a batch.
Chat and command-result scroll surfaces have distinct native identities so a
read result cannot inherit the chat's sticky bottom position or stale pixels.
Completed tool output folds only in the view. F2 or `/details` exposes retained
messages, including their full text; unconfirmed and unsuccessful outcomes are
never hidden as ordinary success. PgUp/PgDn pauses following, while F3 explicitly
returns to the latest output without changing or sending the draft.

Ctrl+L and `/connect` list every provider a profile can connect, built from the
SDK's `HOSTED_PROVIDERS` plus GitHub Copilot (`apps/tui/src/connect.ts`). Opening
the list starts no sign-in. `/connect copilot`, `/connect chatgpt` and
`/connect openrouter` sign in directly.

`/computers` (`apps/tui/src/computers.ts`) lists the paired computers and their
chats from the SDK's `HostSet`, which is open only while the list is shown.
Switching replaces the shown client like a profile switch does and carries nothing
over. This computer's client stays connected, because the other one is reached
through its service, and it keeps answering `/hosts`. Profiles are switched on this
computer only.

The model lists (`/models` or Ctrl+M, and Kupo's decision model) have a filter
line. Typed characters, `j` and `k` included, go to the filter; the list then
shows the matches of the SDK's `searchModels`, best match first, so a query
finds the same models as in the desktop app. It searches the model name, its
IDs, the provider name shown in the row and the AI lab. Backspace edits the
filter, Esc clears it and a second Esc closes the list, Up/Down move
(Shift+Up/Down by five) and Enter chooses the highlighted row. "No models
match" replaces an empty result, and Enter then chooses nothing. With a blank
filter the models sit under one heading per provider, in the order the service
lists them, and the arrows skip the headings. A model that two providers offer
is listed under both and each row selects its own model ID; the service
decides which offerings a profile lists. `*` marks the current model. Read-only
runtime checks keep their own "Runtime checks" group after the models. The
grouping and cursor rules are pure functions in `apps/tui/src/model-picker.ts`.

Protocol 141 (D125) adds four things to these screens:

- **Starred models.** Ctrl+T stars or unstars the highlighted model in both
  model lists (`sdk.models.setFavorite`). A star is one `ModelInfo.id`, so the
  same model from two providers is starred separately. With a blank filter a
  "Starred" group comes first and each starred model also stays under its
  provider; a typed filter keeps one ranked list. `[starred]` marks a starred
  row. Unstarring from the Starred group moves the highlight to the model's
  provider row. A star selects nothing and changes no permission.
- **One model, several providers.** The service now lists every usable
  offering, so such a model has one row per provider and each is selected by
  its own ID. The Kupo decision model list says "one of N providers" on those
  rows, and Kupo decides with exactly the chosen one. `/settings`, Model
  providers, lists the models that two or more enabled providers offer
  (`modelProviderChoices`) and Enter sets the preferred provider
  (`sdk.models.selectSource`): the one Kupo and `/model` use when a model is
  named without a provider. That change invalidates saved approvals, as the
  screen says. Kupo's pool itself has no TUI editor; it names offerings by ID
  in the settings JSON or with `/kupo`.
- **Ultracode.** In a chat whose model has `ModelInfo.ultracode` (Claude Code
  agent models), a line above the composer shows "Ultracode: on|off" and F11
  toggles it with `sdk.sessions.ultracode`, or queues the `ultracode` control
  while a turn runs. `/ultracode [on|off]` is the SDK's slash form. Other
  models show no toggle. Ultracode plans many subagents per task and uses more
  of the plan; the line says so.
- **Limit reset.** A chat that a usage limit stopped shows the SDK's
  description of the limit, with its reset time, above the composer. F10 (or
  a click) opens the choices: continue automatically at reset
  (`sdk.sessions.setContinueAtReset`, this chat only, overriding the profile
  setting), do not continue automatically, continue all at reset
  (`sdk.sessions.continueAllAtReset`, which reports the chats it skipped and
  why), and continue now. When the limit cannot continue by itself the first
  choice shows the SDK's reason. F10 keeps retrying a failed model request
  when one is shown; `/interrupted at-reset ID [off]` and
  `/interrupted at-reset all` do the same as text. While `limitResetFor`
  reports a reset still ahead, the schedule dialog (hold a prompt with
  Cmd/Ctrl+Enter) offers "When the usage limit resets" as its last choice, an
  ordinary scheduled prompt at that time. Only harnesses that report a limit
  get this: per the SDK, ACP agents report none and GitHub Copilot and ChatGPT
  failures carry no reset time.
- **Other accounts and models at a limit (D128).** The same F10 choices list
  what `sdk.sessions.limitAlternatives` returns: each other account of the
  agent, with the SDK's reason when it is not offered, and "Continue on
  another model", which opens the model list with its filter. Enter on an
  offered one calls `sdk.sessions.switchLimit`; one that is not offered shows
  its reason and changes nothing. Nothing switches by itself, including
  continue at reset and continue all. `/interrupted alternatives ID` and
  `/interrupted switch ID account|model VALUE` are the SDK's text forms.
- **Agent accounts (D128).** `/usage accounts`, or `/settings`, Agent
  accounts, lists every account of every agent harness
  (`sdk.accounts.usageRows`) with its sign-in state, usage summary and, for an
  account Moguri created, the sign-in command to run in your own terminal.
  Enter uses the account for new turns (`sdk.accounts.select`); a harness
  with one account shows the SDK's reason instead. `/usage account
  add|rename|use|remove|refresh` go to the SDK's `executeUsageCommand`, also
  without a chat. Moguri never signs in.
- **One chat (D152).** With `experiments.oneChat` on, the terminal starts in
  the chat `sdk.oneChat.open` returns, unless a chat was named at the start.
  That chat's transcript shows `oneChatView`: what was asked with its files,
  and a card per task. `/one-chat tasks|projects|github [TEXT]` opens the lists
  (`one-chat.ts` builds their rows); a task's screen replies
  (`sdk.oneChat.reply`), opens it, stops it or starts the sentence that
  corrects its project. `on` and `off` call `sdk.oneChat.setEnabled`.
  The box sends the SDK's `ONE_CHAT_COMMANDS` with the message. The service
  queues nothing else in this chat, so the terminal runs its own screen and
  file commands directly with `executeSlash`; every other command is refused
  with the SDK's reason. Held messages are refused: each one is sent at once.
- **External Claude Code sessions (D127).** `/external`, or `/settings`,
  External sessions, lists the waiting permission requests first and then the
  sessions Moguri watches but does not own. A request opens allow once, deny
  or return (`sdk.external.respond`); only the user answers one. A session
  opens its actions, built from `sdk.external.actions`: queue a note or send a
  prompt (both fill the command line with `/external note|prompt ID` so the
  text is written there), withdraw a queued note, stop a background session
  and take the session over as a copy in a new chat (`sdk.external.adopt`).
  Stop and take over ask once more, with "Do not stop" or "Do not take over"
  as the first choice.
  An action that is not possible stays listed with the SDK's reason. Every
  other form (`on`, `off`, `refresh`, `show ID`, `allow`, `deny`, `hook
  status|install|remove`) goes to the SDK's `executeExternalCommand`; a hook
  change prints the exact diff and the digest that consents to it.
- **Review notes and the review agent (D126).** `/review-notes` and its
  `add`, `resolve`, `reopen`, `remove`, `send`, `checks`, `threads` and `stop`
  forms are the SDK's slash command. `/review-notes run [pr]` opens the cost
  preview (`sdk.review.preview`, shown with `reviewPreviewSummary`): the
  review starts only when "Start the review" is chosen there
  (`sdk.review.start` with that preview's digest), and "Do not start" is the
  first choice. Without a review model the start is refused; "Choose the
  review model", or `/settings`, Review model, opens the model list with its
  filter, without agent harness models and Kupo, and saves `review.model`.
  `/review-notes run confirm DIGEST` stays available as text.

Protocol 146 (D131) adds reviews of a pull request that has no chat:

- **Open one.** `/review-notes pr [PROJECT] NUMBER` works with and without a
  current chat. PROJECT is a project's ID or unique name; without it the
  current chat's project is used. The screen shows the pull request's state
  (`reviewPullRequestLine`), its runs (`reviewRunLine`), the last result with
  its requirements, and one row per note with its file and line. Notes and runs
  come live from the snapshot (`sdk.review.pullRequest.notes` and `runs`); the
  state is read from GitHub when the screen opens and with "Read the pull
  request again".
- **Preview and start.** "Preview a review" opens the same confirmation screen
  as a chat's review, with the work items used and those linked but not read.
  A moved head or changed input is refused by the service; "Read the preview
  again" shows the new one. A change over 512 KiB opens the file list, where
  Enter picks files; "Pick files to review" opens it for any change.
- **Notes.** A note opens in full with the lines it was written on, and can be
  resolved, reopened, removed or sent alone. "Send open notes" has one row per
  chat the service lists (`pullRequest.send`), plus a steer row while that chat
  runs a turn. Without such a chat the row shows the service's reason. One
  prompt holds at most 50 notes, so the row then says "the first 50".
- **Moving on.** An answer that arrives after the user left the screen never
  pulls them back. Leaving does not stop a review.

`moguri review` gives the same on the command line: `show`, `diff`, `preview`,
`start`, `stop`, `resolve`, `reopen`, `remove` and `send`
(`apps/cli/src/review.ts`). JSON goes to stdout and a readable summary to
stderr; every refusal exits with 1. `start` needs the `--digest` of a preview
and `--confirm-cost`, with the same files as that preview:

```sh
moguri review preview 12 --project PROJECT_ID
moguri review start 12 --project PROJECT_ID --digest SHA --confirm-cost
moguri review show 12 --project PROJECT_ID
```

`start` returns once the review runs; `show` lists its outcome. Nothing in the
TUI or the CLI posts to GitHub.

Protocol 147 (D132) adds `review-run` to the Inbox: a code review finished,
failed or was interrupted. Opening its chat does not read the entry, because the
chat does not show the review; like CI entries it is read in `/inbox`.

Protocol 145 (D130) adds Claude Code's own model list and its updates:

- **More models.** Every model list shows the names the service sends, such as
  "Claude Agent / Opus 5.6". Within a provider the models without
  `ModelInfo.older` come first, then a "+ More models (N)" row
  (`splitOlderModels`). Enter on it shows or hides the older versions and
  selects nothing. An older version that is in use stays listed while the row is
  closed, a starred one is also in the Starred group, and a typed filter
  searches all of them. The Anthropic API provider gets the same layout.
- **A version that is gone.** `/models` says when the chat's model is not offered
  now. Sending a prompt then shows the SDK's `claude_agent_model` error. The chat
  keeps its model ID and nothing else is selected.
- **Claude Code itself.** `/models claude`, or `/settings`, Claude Code, shows
  the installed and newest version, whether Claude Code's own list or only the
  model families are offered and why, and the last update with its error
  (`sdk.models.claudeInstallation`). "Update Claude Code" calls
  `sdk.models.updateClaude`. When Moguri cannot run it, the reason and the
  command to run are shown instead. If Claude Code cannot list its sessions
  (`claude_update_unlisted`), a second screen asks whether every session is
  closed, with "Do not update" first. "Automatic updates" is off by default
  (`sdk.models.setClaudeAutoUpdate`). An update that ends, also an automatic one,
  shows its result as a notice. `/models` shows a line when Claude Code is
  outdated.
- **As text.** `/models claude update` and `/models claude auto on|off`; in the
  CLI `moguri models claude`, `moguri models claude update
  [--confirm-no-sessions]` (waits for the result and exits with 1 on a failure)
  and `moguri models claude auto on|off`. Both use `apps/cli/src/claude-code.ts`.

Kupo's decision model (D115) is chosen from F11 in a chat that uses Kupo, or
from `/settings`; `/kupo decision [MODEL_ID|auto]` does the same as text. The
picker lists what `sdk.routing.decisionModels()` returns, says why a model
cannot decide, and shows the SDK's slow local model warning in full while that
model is highlighted, before Enter saves it for the profile. Under each finished
Kupo turn the transcript names the deciding model and its measured time, with
the turn's own warnings.

Navigation uses real OpenTUI mouse hit testing for Current session, Sessions,
Work items and Code requests. Code requests means existing session-linked pull
requests and code-change review, not a new inbox. Navigation is read-only:
listing or switching views must not call a model, answer a question, approve a
tool, fetch GitHub metadata implicitly or consume a draft. Left/right arrows
close/open the sidebar only while navigation has focus; composer arrows retain
normal cursor editing. Slash commands are the primary discoverable actions.
Existing send/newline/hold, queue/steer/interrupt/stop and review semantics remain.
Tab on an inline trigger uses the SDK's `attachmentTriggers` and
`parseAttachmentTrigger`: `^` local files, `:` sessions, `#` issues or pull
requests, `&` project files/folders or GitHub files, and `@` persona mentions,
listed with `sdk.personas.matching`. Tab only shows guidance; it never attaches
or sends anything. Draft attachment chips show `&` for project files and `^`
for other sources.

Only the existing settings event gains additional palette values. No existing
event, ciphertext, retention grant, receipt or user choice is rewritten. The
protocol version must change so an older running service is not reused for new
palette values. Upgrade/restart and failed-upgrade coverage must prove this.
Settings compare-and-swap failures remain explicit; they cannot replace another
client's settings or fall back to another palette. Navigation cannot escape a
local unsaved editor or a settling owned operation.

### Actual combined80 integration

Themes/TUI merged first as main `8eca0de`. The user then authorized a merge
of that actual baseline into the model/workspace branch, without rebasing,
stacking or merging its pull request. The genuinely combined implementation
uses the previously reserved protocol80, not a relabelled standalone79.
It preserves the merged presets, shared `/theme` SDK behavior and actual
JRPG-style OpenTUI navigation together with model continuity and workspace
interactions.

The combined schema requires `theme_catalog_schema='1'`,
`model_selection_continuity_schema='1'`, `queued_slash_schema='1'`,
`project_folder_actions_schema='1'`, `sandbox_multi_root_schema='1'` and the
distinct `theme_model_workspace_convergence_schema='1'`. Exact genuine76,
model77-only, theme78-only and workspace79-only predecessors are validated
against all retained profile histories before their missing features and
version80 commit atomically. A numeric version cannot manufacture a missing
marker. New palette history cannot become theme-less model/workspace history;
retained thinking intent cannot become theme78-only history. Unknown,
corrupt, prematurely marked or numerically downgraded combinations are rejected
without changing original retained bytes.

The historical standalone contract and qualification below remain evidence
for their original source only. Changed80 payloads need their own SDK, TUI,
desktop, native and packaging evidence. The actual merged TUI now uses shared
queued text intake and compatible client claims instead of its development
block. View/theme actions are not eager; actual rendered frames acknowledge
navigation while direct mouse/Tab/key navigation remains direct. The user selected
headless service execution for service-capable commands, while actual UI-only
actions wait for an acknowledged compatible client.
Held text, including `/yolo`, remains inert. Only unheld stop/approval/yolo
controls are live. Real user-gate scheduling, original continuation reviews,
retained responses and draft provenance follow
[the shared command contract](https://github.com/moguri-dev/moguri/blob/main/docs/architecture/workspace-experience.md#shared-queued-command-primitives).

### Historical independent schema lineage and integration gate

This branch uses protocol/schema **78** and `theme_catalog_schema='1'`. Genuine
baseline 76 has neither this marker nor
`model_selection_continuity_schema`. The migration advances 76 directly to 78,
adds only the theme marker and does not manufacture model-continuity provenance.
Missing/corrupt current markers, premature older markers and new palette history
relabelled as older data are rejected without rewriting retained bytes.

Protocol 77 and `model_selection_continuity_schema='1'` belong to a separate
in-progress model-controls workstream. This standalone build explicitly refuses
that lineage rather than attempting to read unknown fields or marking its
migration complete. Conversely, an older protocol-77 build must reject a newer
78 store. Human landing order is model-controls first, then themes, with actual
combined-source marker/history convergence and requalification before the second
PR becomes merge-ready. Neither branch may infer a completed feature migration
from the numeric version, lower 78 or borrow the other's native payload receipts.
This is a documented integration gate, not a dependency imported into this PR.
That workstream subsequently reserved protocol 79 for its command-intake,
folder-management and grouped-project Sandbox follow-up, and protocol 80 for
the eventual actual combined themes build. Neither reservation is implemented
or claimed qualified here. Genuine standalone 78 receipts remain 78 evidence;
actual combined 80 source, markers and payload identities require new evidence.
The known upcoming 79 markers are `queued_slash_schema='1'`,
`project_folder_actions_schema='1'` and `sandbox_multi_root_schema='1'`, alongside
the independent model-continuity marker. The proposed `sdk.commands.submit(...)`
intake and client registration/acknowledgement contract are not implemented or
approximated here. `sdk.slash(...)` remains the lower-level immediate dispatcher
for explicit direct SDK use, not proof of ordered chat submission.

The owner subsequently selected intentional queued slash-command execution in
the other workstream. Its actual shared intake/dispatch contract must also be
integrated before this PR becomes merge-ready. This branch does not invent a
second queue or enqueue raw slash text that baseline workers could interpret as
a model prompt. Idle Enter may execute a new view/theme/quit action with no
earlier work; held commands, active turns or an earlier queue instead preserve
the command draft and report the missing intake explicitly. Click/Tab view
navigation remains available. This fail-closed development boundary is not completed queued-slash
support. The user subsequently confirmed only live stop/approval controls and
`/yolo` as bypasses in the other workstream; navigation and theme changes are
not exempt. This branch neither adds `/yolo` nor invents that dispatch contract.

## Prerequisite measurements

Before feature integration, `npm run spike` and
`node scripts/platform-spikes.mjs` ran on macOS arm64 with the pinned Node 26.12
runtime. Missing dependencies were restored with `npm ci`; its audit reported
zero vulnerabilities.

| Generated prerequisite | Result |
| --- | --- |
| Intercepted provider discovery/streaming/cancellation | PASS; six requests, cancellation 31.33 ms |
| SQLite WAL/crash/rebuild, 1,000 events | PASS; append p95 3.17 ms, rebuild 0.83 ms |
| Owned nested PTY group | PASS; cancellation 152.03 ms, zero fixture survivors |
| OpenTUI streaming, 60 updates | PASS; average update 17.06 ms |
| Hidden Electron, 10,000 rows | PASS; cold start 220.42 ms, 447.02 MiB, scroll frame 8.16 ms |
| Bounded Node filesystem/Git baseline, 2,000 files | PASS; search 1.13 ms, status 7.73 ms |
| SQLite vector/graph, 500 rows | PASS; 6.06 ms |
| Official MCP discovery/call/result | PASS |

The generic historical spike still explicitly reports FAIL/unavailable for live
provider entitlement, Rust/Linux supervision, signed/notarized packaging, native
SendBox, live multi-model/decision quality, personal SSH and the original full
attachment/budget roadmap. These measurements do not qualify those capabilities
or claim evidence from another branch. OpenTUI's experimental FFI warning remains.

## Acceptance evidence

Qualification uses generated fixtures, the actual native OpenTUI renderer and
terminal mouse/key byte parsing, plus hidden Electron and an independently packed
SDK consumer. Required coverage includes every named palette in both modes,
text/control/selection/focus contrast, saved/custom theme compatibility,
cross-client updates, actual mouse tabs, focus-safe sidebar arrows, slash
completion and execution, resizing, retained drafts and untouched approvals.
No personal credentials, live inference or visible user application is used.

### Standalone qualification, 2026-10-29

Runtime source is `37ddfa8`; earlier `2640caa` previews and `4d298a1` development
receipts remain historical, not relabelled final evidence. Subsequent
documentation does not change runtime payloads.

| Gate | Result |
| --- | --- |
| Type checks and production build | PASS |
| Complete Node/worker/CLI/native-TUI suite | 1,814 passed, 14 declared physical-native skips, zero failures; 1,828 total / 1,529.77 s |
| Complete hidden Electron suite | 254 passed, three declared skips, zero failures; 257 total / 8.1 min |
| Focused predecessor migration, rollback, provenance and restart suite | 118 passed, zero skips or failures |
| Focused TUI interaction suite | 58 passed, one physical-native skip; includes the existing workflows and new navigation cases |
| Final navigation/focus/compact-decision cases | 11 passed, zero failures; actual native mouse/key parsing, no callback-only substitute |
| Packed external SDK types, browser-safe root/React, explicit Node/MCP, installed worker/CLI/TUI and audits | PASS; zero vulnerabilities |
| Root dependency audit | PASS; zero vulnerabilities |
| Generated pinned loopback SSH primitive on rebuilt worker/bridge | PASS; one generated inference request / 178.83 ms |
| Ten presets, two modes, 620 shared RGB pair checks | PASS; minimum normal text 4.587:1, control boundary 3.485:1, accent 4.820:1 |
| Actual native selected cells and hidden desktop controls | PASS across all presets and modes; saved custom colors, System event handling, reload and cross-client state remain intact |

The contrast matrix measures the declared shared RGB pairs, not whole-app WCAG
certification on arbitrary terminal palettes or physical displays. The native
UI previews are generated OpenTUI character/color frames rendered with a system
monospace font. They show actual tested views, not a personal terminal capture
or a replacement terminal renderer.

The 14 unit skips need qualified immutable physical SendBox receipts for these
exact payloads. The three desktop skips are the actual packaged CLI installation
and two physical-native Sandbox flows. The generated passes do not qualify those
boundaries, Linux, signed/notarized packaging or the later combined protocol 80.
OpenTUI's experimental FFI warning and the existing lazy Ghostty chunk-size
warning remain. CI is intentionally main-only; working branches do not trigger it.

### Exact protocol-78 payload identities

These are SHA-256 values of this branch's final rebuilt bytes, not receipts from
another workstream or a claim that an older native image contains them.

| Payload | SHA-256 |
| --- | --- |
| `dist/worker.mjs` | `4fd650f4fa4e09d0d83363133723327d35e55ecab1fa81fd8aa27921da932541` |
| `dist/remote-bridge.mjs` | `f67aaa589778c2b76c7c0b0f290b9ab83e48ffc7782ad4ba61a1078cc1b57409` |
| `dist/terminal-bridge.mjs` | `0cc11fbf82834c13a2c39f51364f965adff535fc382b55195397802420689948` |
| `dist/terminal-broker.mjs` | `c8588fc74de4bc590495653f475551de6fdc96667153a7893df463d3ff7557b2` |
| `dist/tui.mjs` | `3670114687506717b2aab8fe2622e668c61bfca250a106f3dc19818664dcd7b0` |
