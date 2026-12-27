import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { cursorIndex, pickerRows, rowId, STARRED_LABEL, type PickerChoice, type PickerItem, type PickerRow } from "../apps/tui/src/model-picker.ts";
import { MoguriSdk, type ModelInfo, type Session, type Snapshot } from "@moguri-dev/sdk";
import { localModelId } from "@moguri-dev/sdk/testing";
import { setupFixture, waitFor } from "./fixture.ts";
import { closeTui, waitTuiFrame } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";

const generated = (id: string, name: string, change: Partial<ModelInfo> = {}): ModelInfo => ({ id, name, contextWindow: 32768, imageInput: false, ...change });
const entry = (model: ModelInfo, provider: string): PickerItem => ({ key: model.id, name: model.name, description: provider, provider, model });
const shape = (rows: PickerRow<PickerChoice>[]) => rows.map((row) => row.kind === "heading" ? `# ${row.label} (${row.count})` : `${row.item.section ?? "-"} ${row.item.key}${row.item.starred ? " *" : ""}`);
// The main pane only: the sidebar sits left of the first vertical rule on each line.
const pane = (terminal: Awaited<ReturnType<typeof createTestRenderer>>) => terminal.captureCharFrame().split("\n").map((line) => line.slice(line.indexOf("│") + 1)).join(" ").replace(/\s+/g, " ");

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

test("starred models come first in their own group and stay under their provider", () => {
  const north = entry(generated("north.generated-twin", "Generated Twin", { source: "hosted", providerId: "generated-north" }), "Generated North");
  const south = entry(generated("south.generated-twin", "Generated Twin", { source: "local", providerId: "generated-south" }), "Generated South");
  const solo = entry(generated("north.generated-solo", "Generated Solo", { source: "hosted", providerId: "generated-north" }), "Generated North");
  const pinned = [{ key: "", name: "Automatic", description: "Generated pinned choice" }];
  const input = { pinned, models: [north, south, solo] };

  assert.deepEqual(shape(pickerRows({ ...input, favorites: [], filter: "" })),
    ["- ", "# Generated North (2)", "- north.generated-twin", "- north.generated-solo", "# Generated South (1)", "- south.generated-twin"], "no Starred heading without a star");
  const rows = pickerRows({ ...input, favorites: ["south.generated-twin", "generated-stale-id"], filter: "" });
  assert.deepEqual(shape(rows), ["- ", `# ${STARRED_LABEL} (1)`, "starred south.generated-twin *", "# Generated North (2)", "- north.generated-twin", "- north.generated-solo",
    "# Generated South (1)", "- south.generated-twin *"], "one provider's offering is starred, the other provider's is not");
  const ids = rows.flatMap((row) => row.kind === "item" ? [rowId(row.item)] : []);
  assert.equal(new Set(ids).size, ids.length, "a starred model's two rows are told apart");
  assert.equal(cursorIndex(rows, "south.generated-twin"), 7);
  assert.equal(cursorIndex(rows, ids[1]!), 2);
  assert.ok(rows.every((row) => row.kind === "heading" || row.item.key === "" || row.item.modelId === row.item.key), "every model row names the ID a star belongs to");
  assert.deepEqual(shape(pickerRows({ ...input, favorites: ["south.generated-twin", "north.generated-solo"], filter: "" })).slice(1, 4),
    [`# ${STARRED_LABEL} (2)`, "starred south.generated-twin *", "starred north.generated-solo *"], "starred models keep the list's order");
  assert.deepEqual(shape(pickerRows({ ...input, favorites: ["south.generated-twin"], filter: "twin" })), ["- north.generated-twin", "- south.generated-twin *"],
    "a typed filter stays one ranked list and still marks the star");
});

test("the TUI stars one provider's offering with Ctrl+T, lists it first and sets a model's preferred provider", {
  timeout: ciTime(40_000),
}, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const copilot = sdk.getState().snapshot!.provider.models.find((model) => model.id === fixture.modelId)!;
  const settings = sdk.settings.get()!, twin = localModelId("generated-twin-source", fixture.modelId);
  await sdk.settings.update({ ...settings.values, localModels: [{ id: "generated-twin-source", name: "Generated twin endpoint", enabled: true, baseUrl: `${fixture.baseUrl}/v1`, auth: "none",
    models: [{ id: fixture.modelId, name: copilot.name, contextWindow: fixture.contextWindow, maxTokens: 128, imageInput: false }] }] }, settings.revision);
  await waitFor(() => sdk.getState().snapshot?.provider.models.some((model) => model.id === twin));
  assert.ok(sdk.getState().snapshot!.provider.models.some((model) => model.id === fixture.modelId), "both providers' offerings of one upstream model are listed");
  const terminal = await createTestRenderer({ width: 120, height: 48, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), frame = () => pane(terminal);
  const favorites = () => sdk.settings.get()?.values.favoriteModels ?? [];
  const open = async () => { terminal.mockInput.pressKey("m", { ctrl: true }); await waitTuiFrame(terminal, "Ctrl+T stars or unstars."); };
  const chosen = async (id: string) => { await waitFor(() => fixture.session().controls.modelId === id); await waitTuiFrame(terminal, "Write a prompt"); };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await waitTuiFrame(terminal, "Write a prompt");

    await open();
    assert.doesNotMatch(frame(), /--- Starred/);
    assert.match(frame(), /--- GitHub Copilot \(1\) --- .*--- Generated twin endpoint \(1\) ---/);
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressKey("t", { ctrl: true });
    await waitFor(() => favorites().length === 1);
    assert.deepEqual(favorites(), [twin], "the star belongs to the highlighted provider's offering");
    await waitTuiFrame(terminal, "--- Starred (1) ---");
    assert.match(frame(), new RegExp(`--- Starred \\(1\\) --- ${copilot.name} \\[starred\\] \\d+ context tokens / Generated twin endpoint --- GitHub Copilot \\(1\\) --- .*${copilot.name} \\d+ context tokens / GitHub Copilot --- Generated twin endpoint \\(1\\) --- . ${copilot.name} \\[starred\\]`));
    assert.equal(fixture.session().controls.modelId, null, "a star selects nothing");
    for (let step = 0; step < 6; step++) terminal.mockInput.pressArrow("up");
    terminal.mockInput.pressEnter();
    await chosen(twin);

    await open();
    assert.match(frame(), new RegExp(`--- Starred \\(1\\) --- .*\\* ${copilot.name} \\[starred\\]`));
    terminal.mockInput.pressKey("t", { ctrl: true });
    await waitFor(() => favorites().length === 0); await terminal.flush();
    const deadline = Date.now() + ciTime(8000);
    while (frame().includes("--- Starred") && Date.now() < deadline) { await new Promise((resolve) => setTimeout(resolve, 30)); await terminal.flush(); }
    assert.doesNotMatch(frame(), /--- Starred|\[starred\]/);
    terminal.mockInput.pressArrow("up"); terminal.mockInput.pressEnter();
    await chosen(fixture.modelId);
    assert.equal(fixture.requests.length, 0);

    assert.equal(sdk.models.catalogue().models[0]!.sourceModelId, fixture.modelId);
    terminal.mockInput.pressKey("g", { ctrl: true }); await waitTuiFrame(terminal, "Model providers: which provider a model uses");
    for (let step = 0; step < 4; step++) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Preferred provider per model");
    assert.match(frame(), new RegExp(`\\* ${copilot.name} / GitHub Copilot .*${copilot.name} / Generated twin endpoint`));
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await waitFor(() => sdk.models.catalogue().models[0]?.sourceModelId === twin);
    await waitTuiFrame(terminal, `${copilot.name} now prefers Generated twin endpoint.`);
    assert.equal(fixture.session().controls.modelId, fixture.modelId, "a chat keeps the offering it chose");
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("F11 toggles Ultracode only for a model that accepts it", { timeout: ciTime(30_000) }, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const agent: ModelInfo = { id: "claude-agent.generated", name: "Generated Claude Agent model", contextWindow: 200_000, imageInput: false, source: "claude-agent", ultracode: true };
  const scenario = { agent: false, ultracode: false }, calls: Array<[string, boolean]> = [];
  showSnapshot(sdk, (snapshot) => !scenario.agent ? snapshot : { ...snapshot, provider: { ...snapshot.provider, models: [...snapshot.provider.models, agent] },
    sessions: snapshot.sessions.map((session): Session => session.id !== fixture.sessionId ? session :
      { ...session, controls: { ...session.controls, modelId: agent.id, ...(scenario.ultracode ? { ultracode: true } : {}) } }) });
  const result = await sdk.refresh();
  Object.assign(sdk.sessions, { ultracode: async (sessionId: string, on: boolean) => { calls.push([sessionId, on]); scenario.ultracode = on; await sdk.refresh(); return result; } });
  const terminal = await createTestRenderer({ width: 120, height: 42, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer);
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await waitTuiFrame(terminal, "Write a prompt");
    assert.doesNotMatch(pane(terminal), /Ultracode/, "no toggle without a model that accepts Ultracode");
    terminal.mockInput.pressKey("F11"); await new Promise((resolve) => setTimeout(resolve, 60)); await terminal.flush();
    assert.deepEqual(calls, []);

    scenario.agent = true; await sdk.refresh();
    await waitTuiFrame(terminal, "Ultracode: off | F11 toggles");
    assert.match(pane(terminal), /uses more of your plan/);
    terminal.mockInput.pressKey("F11");
    await waitTuiFrame(terminal, "Ultracode: on | F11 toggles");
    terminal.mockInput.pressKey("F11");
    await waitTuiFrame(terminal, "Ultracode: off | F11 toggles");
    assert.deepEqual(calls, [[fixture.sessionId, true], [fixture.sessionId, false]]);
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("a chat stopped at a usage limit shows its reset and F10 chooses continue at reset for it or for all", { timeout: ciTime(30_000) }, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const reset = new Date(Date.now() + 3 * 3_600_000).toISOString(), resume = new Date(Date.parse(reset) + 60_000).toISOString();
  const scenario: { automatic?: boolean; resumeAt: string | null } = { resumeAt: resume }, calls: unknown[][] = [];
  showSnapshot(sdk, (snapshot) => ({ ...snapshot,
    settings: { ...snapshot.settings, values: { ...snapshot.settings.values, interactions: { ...snapshot.settings.values.interactions, continueAfterLimit: false } } },
    sessions: snapshot.sessions.map((session): Session => session.id !== fixture.sessionId ? session : { ...session, interruption: { cause: "limit", turnId: null, queuedItemIds: [], at: new Date().toISOString(),
      limit: { harness: "claude-agent", resetsAt: reset, resumeAt: scenario.resumeAt, ...(scenario.automatic === undefined ? {} : { automatic: scenario.automatic }) } } }) }));
  const result = await sdk.refresh();
  Object.assign(sdk.sessions, {
    setContinueAtReset: async (sessionId: string, automatic: boolean) => { calls.push(["one", sessionId, automatic]); scenario.automatic = automatic; await sdk.refresh(); return result; },
    continueAllAtReset: async () => { calls.push(["all"]); return { changed: [fixture.sessionId, "generated-other-chat"], skipped: [{ sessionId: "generated-skipped-chat", reason: "Generated reason." }] }; },
  });
  const terminal = await createTestRenderer({ width: 120, height: 46, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), frame = () => pane(terminal);
  // Banner text wraps, so these waits read the pane with its line breaks folded.
  const shows = async (text: string) => {
    const deadline = Date.now() + ciTime(8000);
    do { await new Promise((resolve) => setTimeout(resolve, 15)); await terminal.flush(); if (frame().includes(text)) return; } while (Date.now() < deadline);
    throw new Error(`The generated TUI never showed ${JSON.stringify(text)}:\n${terminal.captureCharFrame()}`);
  };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await shows("F10 chooses what happens at the reset.");
    assert.match(frame(), /\[!\] Stopped at the Claude Code usage limit, which resets at .*This chat waits for you\. F10 chooses/);

    terminal.mockInput.pressKey("F10");
    await shows("Usage limit / what happens at the reset");
    assert.match(frame(), /Continue automatically at reset Continues this chat by itself .*\* Do not continue automatically .*Continue all at reset/);
    terminal.mockInput.pressEnter();
    await shows("This chat continues by itself when its limit resets.");
    assert.deepEqual(calls, [["one", fixture.sessionId, true]]);
    await shows("Continues automatically at");

    terminal.mockInput.pressKey("F10");
    await shows("* Continue automatically at reset");
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await shows("Continue at reset is now on for 2 chats.");
    assert.match(frame(), /Skipped .*: Generated reason\./);
    assert.deepEqual(calls.at(-1), ["all"]);

    scenario.resumeAt = null; scenario.automatic = undefined; await sdk.refresh();
    await shows("This limit cannot continue by itself");
    terminal.mockInput.pressKey("F10");
    await shows("Usage limit / what happens at the reset");
    assert.match(frame(), /Continue automatically at reset This limit cannot continue by itself/, "the SDK's reason replaces the time");
    terminal.mockInput.pressEscape(); await shows("F10 chooses what happens at the reset.");

    await terminal.mockInput.typeText("Generated work for after the reset."); terminal.mockInput.pressEnter({ ctrl: true });
    await shows("No, schedule");
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await shows("When the usage limit resets /");
    for (let step = 0; step < 6; step++) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
    const scheduled = await waitFor(() => sdk.getState().snapshot?.scheduledPrompts.find((prompt) => prompt.sessionId === fixture.sessionId));
    assert.equal(scheduled.dueAt, reset, "new work is scheduled for the reported reset");
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});
