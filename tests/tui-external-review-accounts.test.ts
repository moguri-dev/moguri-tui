import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { accountRows, externalActionRows, externalQuestionText, externalRequestRows, externalRows, limitAlternativeRows, reviewStartRefusal } from "../apps/tui/src/steering.ts";
import { MoguriSdk, externalSessionActions, type AccountUsageRow, type ExternalApproval, type ExternalSession, type ExternalSnapshot, type LimitAlternatives, type ModelInfo, type ReviewPreview, type Session, type Snapshot } from "@moguri-dev/sdk";
import { setupFixture, waitFor } from "./fixture.ts";
import { closeTui, paneText } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";

type Terminal = Awaited<ReturnType<typeof createTestRenderer>>;
// Dialog text wraps, so the wait reads the pane with its line breaks folded.
const reader = (terminal: Terminal) => async (text: string) => {
  const deadline = Date.now() + ciTime(8000);
  do { await new Promise((resolve) => setTimeout(resolve, 15)); await terminal.flush(); if (paneText(terminal).includes(text)) return; } while (Date.now() < deadline);
  throw new Error(`The generated TUI never showed ${JSON.stringify(text)}:\n${terminal.captureCharFrame()}`);
};
const down = (terminal: Terminal, steps: number) => { for (let step = 0; step < steps; step++) terminal.mockInput.pressArrow("down"); };

/** Shows the TUI a changed copy of each snapshot, for states the generated service cannot reach without Claude Code or a real usage limit. */
function showSnapshot(sdk: MoguriSdk, change: (snapshot: Snapshot) => Snapshot): void {
  const read = sdk.getState;
  let source: ReturnType<typeof read> | undefined, shown: ReturnType<typeof read> | undefined;
  Object.assign(sdk, { getState: () => {
    const state = read();
    if (state !== source || !shown) { source = state; shown = state.snapshot ? { ...state, snapshot: change(state.snapshot) } : state; }
    return shown;
  } });
}

const at = "2026-01-05T10:00:00.000Z";
const generatedSession = (change: Partial<ExternalSession> = {}): ExternalSession => ({ id: "generated-external-1", agent: "claude-code", nativeId: "generated-native-1", shortId: "gen1", cwd: "/generated/work",
  name: "Generated refactor", state: "idle", waitingFor: null, background: true, source: { listed: true, hooked: true }, projectId: "generated-project", startedAt: at, firstSeenAt: at, lastSeenAt: at, lastActivityAt: at,
  summary: "Generated summary line", transcriptPath: null, notes: [], adoptedSessionId: null, revision: 1, ...change });
const generatedExternal = (change: Partial<ExternalSnapshot> = {}): ExternalSnapshot => ({ sessions: [generatedSession()], approvals: [], actions: [],
  hooks: { installed: true, settingsPath: "/generated/settings.json", port: 47843, tokenDigest: "generated-token-digest", blockDigest: "generated-block-digest", fileDigest: "generated-file-digest", events: [], at, revision: 1 },
  watch: { status: "ok", diagnostic: null, at }, ...change });

test("external rows list waiting requests first and say why an action is unavailable", () => {
  assert.deepEqual(externalRows(generatedExternal(), false).map((row) => row.value), ["on"], "off offers only turning it on");
  const note = { id: "generated-note-1", externalSessionId: "generated-external-1", text: "Generated  note\ntext", queuedAt: at };
  const external = generatedExternal({ sessions: [generatedSession({ notes: [note] })], approvals: [
    { id: "generated-request-1", externalSessionId: "generated-external-1", tool: "Bash", preview: "generated command", requestedAt: at, expiresAt: at, status: "waiting", expiry: null, closedAt: null },
    { id: "generated-request-0", externalSessionId: "generated-external-1", tool: "Edit", preview: null, requestedAt: at, expiresAt: at, status: "denied", expiry: null, closedAt: at }] });
  const rows = externalRows(external, true);
  assert.deepEqual(rows.map((row) => row.value), ["approval:generated-request-1", "session:generated-external-1", "refresh", "status", "off"], "an answered request is not offered again");
  assert.match(rows[0]!.name, /Bash asks permission \/ Generated refactor/);
  assert.match(rows[1]!.description, /^gen1 \/ background \/ \/generated\/work \/ 1 note queued \/ Generated summary line$/);

  const context = { enabled: true, hooksInstalled: true };
  const background = externalActionRows(external.sessions[0]!, externalSessionActions(external.sessions[0]!, context));
  assert.deepEqual(background.map((row) => [row.value, row.reason === undefined]), [["note", true], ["prompt", true], ["stop", true], ["adopt", true], ["withdraw:generated-note-1", true], ["follow", true], ["show", true], ["return", true]]);
  assert.equal(background[4]!.name, "Withdraw queued note: Generated note text");
  const inTerminal = generatedSession({ background: false, state: "working" });
  const terminal = externalActionRows(inTerminal, externalSessionActions(inTerminal, { enabled: true, hooksInstalled: false }));
  assert.deepEqual(terminal.map((row) => [row.value, row.reason === undefined]), [["note", false], ["prompt", false], ["stop", false], ["adopt", false], ["follow", true], ["show", true], ["return", true]]);
  assert.match(terminal[0]!.reason!, /hook/);
  assert.match(terminal[1]!.name, /\[unavailable\]$/);
  assert.match(externalActionRows(inTerminal, null)[0]!.reason!, /no longer listed/);
});

test("account and limit rows never offer what the SDK does not", () => {
  const account = (id: string, label: string, active: boolean, managed: boolean): AccountUsageRow["account"] => ({ id, harness: "claude-agent", label, kind: managed ? "managed" : "default", signedIn: managed ? "signed_out" : "signed_in",
    identity: managed ? null : "generated-plan", createdAt: managed ? at : null, active, checkedAt: at, diagnostic: null,
    ...(managed ? { signIn: { command: "claude auth login", variable: "CLAUDE_CONFIG_DIR", directory: "/generated/accounts/acct-generated" } } : {}) });
  const row = (value: AccountUsageRow["account"], harness: AccountUsageRow["harness"] = "claude-agent"): AccountUsageRow => ({ harness, name: harness === "claude-agent" ? "Claude" : "GitHub Copilot", account: { ...value, harness },
    label: value.label, usage: null, summary: "Unknown", warnings: [], source: null, checkedAt: null });
  const rows = accountRows([row(account("default", "Default", true, false)), row(account("acct-generated", "Generated Work", false, true)), row(account("default", "Default", false, false), "github-copilot")],
    (harness) => harness === "github-copilot" ? "Generated single-account reason." : null);
  assert.deepEqual(rows.map((entry) => entry.value), ['use:["claude-agent","default"]', 'use:["claude-agent","acct-generated"]', 'use:["github-copilot","default"]', "refresh"]);
  assert.equal(rows[0]!.name, "* Claude / Default (generated-plan)");
  assert.match(rows[0]!.reason!, /already uses Default/);
  assert.equal(rows[1]!.reason, undefined);
  assert.match(rows[1]!.description, /signed out \/ Unknown \/ sign in with CLAUDE_CONFIG_DIR='\/generated\/accounts\/acct-generated' claude auth login/);
  assert.equal(rows[2]!.reason, "Generated single-account reason.");

  assert.deepEqual(limitAlternativeRows(null), []);
  const alternatives: LimitAlternatives = { harness: "claude-agent", accountId: "default", accountsNote: null, accounts: [
    { kind: "account", harness: "claude-agent", accountId: "acct-generated", label: "Generated Work", offered: true, reason: null, usage: null, checkedAt: null },
    { kind: "account", harness: "claude-agent", accountId: "acct-spare", label: "Generated Spare", offered: false, reason: "Generated Spare is at its own limit.", usage: null, checkedAt: null }],
    models: [{ kind: "model", modelId: "generated-a", name: "Generated A", offered: true, reason: null }, { kind: "model", modelId: "generated-b", name: "Generated B", offered: false, reason: "Generated reason." }] };
  const choices = limitAlternativeRows(alternatives);
  assert.deepEqual(choices.map((entry) => [entry.value, entry.reason ?? null]), [["account:acct-generated", null], ["account:acct-spare", "Generated Spare is at its own limit."], ["model", null]]);
  assert.match(choices[2]!.description, /^1 of 2 models offered/);
  assert.deepEqual(limitAlternativeRows({ ...alternatives, accounts: [], models: [] }), []);

  const preview: ReviewPreview = { type: "review.run.preview", target: { kind: "local", base: "generated-base", head: null }, modelId: null, inputDigest: "generated-digest",
    inputBytes: { diff: 10, files: 20, workItem: 0, rules: 0, total: 30 }, truncation: { omittedFiles: [], workItemBytes: null, rulesBytes: null }, missing: ["model"], requests: 1, estimatedTokens: null, estimatedUsd: null };
  assert.match(reviewStartRefusal(preview)!, /Choose a review model first/);
  assert.equal(reviewStartRefusal({ ...preview, modelId: "generated-a", missing: ["work-item"] }), null);
});

test("/external answers one request, withdraws a note, stops and takes over only after a second confirmation and fills a note command", { timeout: ciTime(40_000) }, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const scenario = { answered: false, note: true, on: true }, calls: unknown[][] = [], projectId = fixture.session().projectId;
  showSnapshot(sdk, (snapshot) => ({ ...snapshot,
    settings: { ...snapshot.settings, values: { ...snapshot.settings.values, externalSessions: { enabled: scenario.on } } },
    external: generatedExternal({
      sessions: [generatedSession({ projectId, notes: scenario.note ? [{ id: "generated-note-1", externalSessionId: "generated-external-1", text: "Generated queued note", queuedAt: at }] : [] })],
      approvals: [{ id: "generated-request-1", externalSessionId: "generated-external-1", tool: "Bash", preview: "generated command preview", requestedAt: at, expiresAt: at,
        status: scenario.answered ? "allowed" : "waiting", expiry: null, closedAt: scenario.answered ? at : null }] }) }));
  await sdk.refresh();
  const result = {};
  Object.assign(sdk.external, {
    respond: async (requestId: string, allow: boolean) => { calls.push(["respond", requestId, allow]); scenario.answered = true; await sdk.refresh(); return result; },
    withdrawNote: async (noteId: string) => { calls.push(["withdraw", noteId]); scenario.note = false; await sdk.refresh(); return result; },
    stop: async (id: string) => { calls.push(["stop", id]); return result; },
    adopt: async (id: string) => { calls.push(["adopt", id]); return { id: fixture.sessionId }; },
  });
  const terminal = await createTestRenderer({ width: 130, height: 46, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), shows = reader(terminal);
  const open = async () => { await terminal.mockInput.typeText("/external"); terminal.mockInput.pressEnter(); await shows("Claude Code sessions started outside Moguri"); };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await shows("Current session");
    await open();
    assert.match(paneText(terminal), /does not own it.*\[\?\] Bash asks permission \/ Generated refactor.*Generated refactor \/ .*Refresh the list/);

    terminal.mockInput.pressEnter();
    await shows("Bash asks permission in an external session");
    assert.match(paneText(terminal), /generated command preview.*Return without answering.*Allow this one request.*Deny this one request/);
    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows("Allowed that one request.");
    assert.deepEqual(calls, [["respond", "generated-request-1", true]]);
    assert.doesNotMatch(paneText(terminal), /\[\?\] Bash asks permission/, "an answered request leaves the list");

    terminal.mockInput.pressEnter();
    await shows("External session / Generated refactor");
    assert.match(paneText(terminal), /Queue a note.*Send a prompt.*Stop this background session.*Take over in a new Moguri chat.*Withdraw queued note: Generated queued note/);
    down(terminal, 4); terminal.mockInput.pressEnter();
    await shows("Withdrew that note. Claude never read it.");
    assert.deepEqual(calls.at(-1), ["withdraw", "generated-note-1"]);
    terminal.mockInput.pressArrow("up"); terminal.mockInput.pressArrow("up"); terminal.mockInput.pressEnter();
    await shows("Stop external session / Generated refactor");
    assert.match(paneText(terminal), /▶ Do not stop Changes nothing Stop this background session/, "the safe choice is first and highlighted");
    terminal.mockInput.pressEnter();
    await shows("A note or a prompt fills the command line");
    assert.equal(calls.length, 2, "declining stops nothing");
    down(terminal, 2); terminal.mockInput.pressEnter();
    await shows("Stop external session / Generated refactor");
    terminal.mockInput.pressEscape(); await shows("Write a prompt...");
    assert.equal(calls.length, 2, "Esc stops nothing");
    await open(); terminal.mockInput.pressEnter();
    await shows("External session / Generated refactor");
    down(terminal, 2); terminal.mockInput.pressEnter();
    await shows("Stop external session / Generated refactor");
    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows("Asked Claude Code to stop that background session.");
    assert.deepEqual(calls.at(-1), ["stop", "generated-external-1"]);

    terminal.mockInput.pressEnter();
    await shows("External session / Generated refactor");
    down(terminal, 3); terminal.mockInput.pressEnter();
    await shows("Take over external session / Generated refactor");
    assert.match(paneText(terminal), /▶ Do not take over Changes nothing Take over in a new Moguri chat/);
    terminal.mockInput.pressEnter();
    await shows("A note or a prompt fills the command line");
    assert.equal(calls.length, 3, "declining takes nothing over");
    down(terminal, 3); terminal.mockInput.pressEnter();
    await shows("Take over external session / Generated refactor");
    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows("Took the session over as a copy in this chat.");
    assert.deepEqual(calls.at(-1), ["adopt", "generated-external-1"]);

    await open();
    terminal.mockInput.pressEnter();
    await shows("External session / Generated refactor");
    terminal.mockInput.pressEnter();
    await shows("/external note generated-external-1");
    assert.doesNotMatch(paneText(terminal), /External session \/ Generated refactor/, "the note text is written in the command line");
    assert.equal(calls.length, 4, "filling the command queued nothing");
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("/external offers a question's options as answers, writes the others on the command line and follows a session", { timeout: ciTime(40_000) }, async () => {
  const option = (label: string, description: string | null = null) => ({ label, description });
  const colour = { question: "Which generated colour?", header: "Look", multiSelect: false, options: [option("Red", "Generated warm"), option("Blue")] };
  const parts = { question: "Which generated parts?", header: null, multiSelect: true, options: [option("Parser"), option("Docs")] };
  const request = (questions: ExternalApproval["questions"]): ExternalApproval => ({ id: "generated-question-1", externalSessionId: "generated-external-1", tool: "AskUserQuestion", preview: null, requestedAt: at, expiresAt: at, status: "waiting", expiry: null, closedAt: null, questions: questions! });
  assert.deepEqual(externalRequestRows(request([colour])).map((row) => row.value), ["return", "choice:0", "choice:1", "write", "deny"]);
  assert.deepEqual(externalRequestRows(request([colour, parts])).map((row) => row.value), ["return", "write", "deny"]);
  assert.equal(externalQuestionText(request([colour, parts])), "1. Which generated colour?\n   1) Red: Generated warm\n   2) Blue\n2. Which generated parts? (choose any)\n   1) Parser\n   2) Docs");
  assert.equal(externalQuestionText(request([colour])), "Which generated colour?");

  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const scenario: { asks: ExternalApproval["questions"] | null; follow: boolean } = { asks: [colour], follow: false }, calls: unknown[][] = [], projectId = fixture.session().projectId;
  showSnapshot(sdk, (snapshot) => ({ ...snapshot, settings: { ...snapshot.settings, values: { ...snapshot.settings.values, externalSessions: { enabled: true } } },
    external: generatedExternal({ sessions: [generatedSession({ projectId, follow: scenario.follow })], approvals: scenario.asks ? [request(scenario.asks)] : [] }) }));
  await sdk.refresh();
  Object.assign(sdk.external, {
    answer: async (...given: unknown[]) => { calls.push(["answer", ...given]); scenario.asks = null; await sdk.refresh(); return {}; },
    follow: async (id: string, follow: boolean) => { calls.push(["follow", id, follow]); scenario.follow = follow; await sdk.refresh(); return {}; },
  });
  const terminal = await createTestRenderer({ width: 130, height: 46, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), shows = reader(terminal);
  const open = async () => { await terminal.mockInput.typeText("/external"); terminal.mockInput.pressEnter(); await shows("Claude Code sessions started outside Moguri"); };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await shows("Current session");
    await open();
    assert.match(paneText(terminal), /\[\?\] Claude Code asks you \/ Generated refactor/);
    terminal.mockInput.pressEnter();
    await shows("Claude Code asks you in an external session");
    assert.match(paneText(terminal), /Which generated colour\?.*Return without answering.*Red.*Generated warm.*Blue.*Write your own answer.*Don't answer/);
    down(terminal, 2); terminal.mockInput.pressEnter();
    await shows("Sent your answer.");
    assert.deepEqual(calls, [["answer", "generated-question-1", [{ choices: [1] }]]]);

    terminal.mockInput.pressEnter();
    await shows("External session / Generated refactor");
    down(terminal, 4); terminal.mockInput.pressEnter();
    await shows("Your paired phones are notified about this session.");
    assert.deepEqual(calls.at(-1), ["follow", "generated-external-1", true]);
    await shows("Stop following");
    terminal.mockInput.pressEscape(); await shows("Write a prompt...");

    scenario.asks = [colour, parts]; await sdk.refresh();
    await open(); terminal.mockInput.pressEnter();
    await shows("2. Which generated parts? (choose any)");
    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows("/external answer generated-question-1");
    assert.equal(calls.length, 2, "filling the command line sends nothing");
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("/usage accounts lists every account and Enter uses one for new turns", { timeout: ciTime(40_000) }, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const added = await sdk.accounts.add("claude-agent", "Generated Work"), calls: unknown[][] = [];
  // The generated service has no signed-in second account to select.
  Object.assign(sdk.accounts, { select: async (harness: string, accountId: string) => { calls.push([harness, accountId]); return {}; } });
  const terminal = await createTestRenderer({ width: 130, height: 46, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), shows = reader(terminal);
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await shows("Current session");
    await terminal.mockInput.typeText("/usage accounts"); terminal.mockInput.pressEnter();
    await shows("Agent accounts and their usage");
    assert.match(paneText(terminal), /\* Claude \/ Default.*Claude \/ Generated Work.*sign in with CLAUDE_CONFIG_DIR=.*Read sign-in states again/);
    terminal.mockInput.pressEnter();
    await shows("Claude already uses Default for new turns.");
    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows("New Claude turns use Generated Work. A running turn keeps its account.");
    assert.deepEqual(calls, [["claude-agent", added.id]], "the account that already is in use was not selected again");

    terminal.mockInput.pressEscape(); await shows("Write a prompt...");
    await terminal.mockInput.typeText(`/usage account rename claude ${added.id} Generated Renamed`); terminal.mockInput.pressEnter();
    await shows("Generated Renamed");
    await waitFor(() => sdk.accounts.view()?.harnesses.flatMap((harness) => harness.accounts).find((account) => account.label === "Generated Renamed"));
    assert.equal(fixture.requests.length, 0, "accounts never call a model");
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("/review-notes run starts only after the cost preview is confirmed and keeps the filter in the review model list", { timeout: ciTime(40_000) }, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const model = sdk.getState().snapshot!.provider.models.find((entry) => entry.id === fixture.modelId)!, calls: unknown[][] = [];
  await sdk.refresh();
  const result = {};
  Object.assign(sdk.review, {
    preview: async (sessionId: string, target: "local" | "pull-request"): Promise<ReviewPreview> => {
      const modelId = sdk.settings.get()?.values.review?.model ?? null;
      calls.push(["preview", sessionId, target]);
      return { type: "review.run.preview", target: { kind: "local", base: "generated-base", head: null }, modelId, inputDigest: "generated-digest-0123456789", inputBytes: { diff: 1200, files: 3400, workItem: 0, rules: 0, total: 4600 },
        truncation: { omittedFiles: [], workItemBytes: null, rulesBytes: null }, missing: modelId ? ["work-item"] : ["model", "work-item"], requests: 1, estimatedTokens: 1500, estimatedUsd: 0.0125 };
    },
    start: async (sessionId: string, preview: Pick<ReviewPreview, "target" | "inputDigest">) => { calls.push(["start", sessionId, preview.inputDigest]); return result; },
  });
  const terminal = await createTestRenderer({ width: 130, height: 46, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), shows = reader(terminal);
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await shows("Current session");
    await terminal.mockInput.typeText("/review-notes run"); terminal.mockInput.pressEnter();
    await shows("Review this change / confirm what is sent and its cost");
    assert.match(paneText(terminal), /Do not start.*Start the review \[needs a review model\].*Choose the review model None is set/);
    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows("Choose a review model first. Nothing was sent.");
    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows("An agent harness or Kupo cannot be the reviewer".slice(3));
    assert.match(paneText(terminal), /\* No review model/);

    await terminal.mockInput.typeText(model.name);
    await shows(`Filter: ${model.name}`);
    terminal.mockInput.pressEnter();
    await shows(`The review agent now uses ${model.name}.`);
    assert.equal((await waitFor(() => sdk.settings.get()?.values.review?.model ?? undefined)), fixture.modelId);
    await shows("Start the review with this input and cost");
    assert.match(paneText(terminal), new RegExp(`Choose the review model Now ${model.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.equal(calls.some(([kind]) => kind === "start"), false, "choosing a model starts nothing");

    down(terminal, 1); terminal.mockInput.pressEnter();
    await shows(`The review started on ${model.name}.`);
    assert.deepEqual(calls.filter(([kind]) => kind === "start"), [["start", fixture.sessionId, "generated-digest-0123456789"]]);
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("F10 at a usage limit lists other accounts and models and switches only to the one picked", { timeout: ciTime(40_000) }, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const offered = sdk.getState().snapshot!.provider.models.find((entry) => entry.id === fixture.modelId)!;
  const blocked: ModelInfo = { id: "generated-blocked-model", name: "Generated Blocked", contextWindow: 32768, imageInput: false, source: "hosted", providerId: "generated-provider" };
  const reset = new Date(Date.now() + 3 * 3_600_000).toISOString(), calls: unknown[][] = [];
  showSnapshot(sdk, (snapshot) => ({ ...snapshot, provider: { ...snapshot.provider, models: [...snapshot.provider.models, blocked] },
    sessions: snapshot.sessions.map((session): Session => session.id !== fixture.sessionId ? session : { ...session, interruption: { cause: "limit", turnId: null, queuedItemIds: [], at: new Date().toISOString(),
      limit: { harness: "claude-agent", resetsAt: reset, resumeAt: reset } } }) }));
  await sdk.refresh();
  const result = {};
  const alternatives: LimitAlternatives = { harness: "claude-agent", accountId: "default", accountsNote: null, accounts: [
    { kind: "account", harness: "claude-agent", accountId: "acct-generated", label: "Generated Work", offered: true, reason: null, usage: null, checkedAt: null },
    { kind: "account", harness: "claude-agent", accountId: "acct-spare", label: "Generated Spare", offered: false, reason: "Generated Spare is at its own limit.", usage: null, checkedAt: null }],
    models: [{ kind: "model", modelId: offered.id, name: offered.name, offered: true, reason: null }, { kind: "model", modelId: blocked.id, name: blocked.name, offered: false, reason: "Generated Blocked is limited too." }] };
  Object.assign(sdk.sessions, {
    limitAlternatives: (sessionId: string) => sessionId === fixture.sessionId ? alternatives : null,
    switchLimit: async (sessionId: string, alternative: unknown) => { calls.push([sessionId, alternative]); return result; },
  });
  const terminal = await createTestRenderer({ width: 130, height: 46, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), shows = reader(terminal);
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await shows("F10 chooses what happens at the reset.");
    terminal.mockInput.pressKey("F10");
    await shows("Usage limit / what happens at the reset");
    assert.match(paneText(terminal), /Continue on account Generated Work .*Continue on account Generated Spare \[not offered\] Generated Spare is at its own limit\. .*Continue on another model 1 of 2 models offered/);
    assert.match(paneText(terminal), /Another account or model is used only when you pick it here/);
    down(terminal, 5); terminal.mockInput.pressEnter();
    await shows("Generated Spare is at its own limit. Nothing was changed.");
    assert.deepEqual(calls, [], "an account that is not offered is never switched to");
    terminal.mockInput.pressArrow("up"); terminal.mockInput.pressEnter();
    await shows("This chat continues on account Generated Work");
    assert.deepEqual(calls, [[fixture.sessionId, { kind: "account", accountId: "acct-generated" }]]);

    terminal.mockInput.pressKey("F10");
    await shows("Usage limit / what happens at the reset");
    down(terminal, 6); terminal.mockInput.pressEnter();
    await shows("Continue this chat on another model");
    await terminal.mockInput.typeText("blocked");
    await shows("Filter: blocked");
    assert.match(paneText(terminal), /Generated Blocked \[not offered\]/);
    terminal.mockInput.pressEnter();
    await shows("Generated Blocked is limited too. Nothing was changed.");
    assert.equal(calls.length, 1);
    terminal.mockInput.pressEscape();
    await terminal.mockInput.typeText(offered.name);
    await shows(`Filter: ${offered.name}`);
    terminal.mockInput.pressEnter();
    await shows(`This chat continues on ${offered.name}.`);
    assert.deepEqual(calls.at(-1), [fixture.sessionId, { kind: "model", modelId: offered.id }]);
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("the compiled CLI manages accounts and external sessions with the SDK's shared commands", { timeout: ciTime(40_000) }, async () => {
  const fixture = await setupFixture({ exposeModels: true }), sdk = await new MoguriSdk(fixture.service.connection).ready();
  const execute = async (args: string[]) => (await promisify(execFile)(process.execPath, [resolve("dist/cli.mjs"), ...args], { env: { ...process.env, MOGURI_STATE_DIR: join(fixture.directory, "state") } })).stdout;
  try {
    assert.match(await execute(["usage", "account", "add", "claude", "Generated", "Work"]), /Added Generated Work \(acct-[0-9a-f]+\)\. Moguri never signs in for you\./);
    await sdk.refresh();
    const added = sdk.accounts.view()?.harnesses.flatMap((harness) => harness.accounts).find((account) => account.label === "Generated Work");
    assert.ok(added, "the account exists in the profile");
    assert.match(await execute(["usage", "accounts"]), new RegExp(`\\* default .*\\n\\s+${added.id} Generated Work`));
    assert.match(await execute(["usage"]), /Plan usage/);
    await execute(["usage", "account", "remove", "claude", added.id, added.id]);
    assert.doesNotMatch(await execute(["usage", "accounts"]), /Generated Work/);
    assert.match(await execute(["external"]), /External sessions are off\. Use \/external on/);
    assert.match(await execute(["external", "hook", "status"]), /hook is not installed/);
    await assert.rejects(() => execute(["interrupted", "alternatives", "generated-missing-chat"]), /interrupted chat ID/);
    assert.equal(fixture.requests.length, 0, "none of these call a model");
  } finally { sdk.disconnect(); await fixture.close(); }
});
