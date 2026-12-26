import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { cursorIndex, groupByProvider, groupedRows, modelProviderName, moveCursor, pickerRows, type PickerItem, type PickerRow, type PickerChoice } from "../apps/tui/src/model-picker.ts";
import { defaultKupoSettings, KUPO_MODEL_ID, MoguriSdk, type ModelCatalogue, type ModelInfo } from "@moguri-dev/sdk";
import { localModelId } from "@moguri-dev/sdk/testing";
import { fixtureProvider, setupFixture, waitFor } from "./fixture.ts";
import { routedFixture } from "./fixtures/single-routing.ts";
import { closeTui, waitTuiFrame } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";

const generated = (id: string, name: string, change: Partial<ModelInfo> = {}): ModelInfo => ({ id, name, contextWindow: 32768, imageInput: false, ...change });
const entry = (model: ModelInfo, provider: string, change: Partial<PickerItem> = {}): PickerItem => ({ key: model.id, name: model.name, description: provider, provider, model, ...change });
const shape = (rows: PickerRow<PickerChoice>[]) => rows.map((row) => row.kind === "heading" ? `# ${row.label} (${row.count})` : row.item.key);

test("picker groups keep first-seen provider order and a caller can put its own group first", () => {
  const items = [{ id: "a", provider: "Generated North" }, { id: "b", provider: "Generated South" }, { id: "c", provider: "Generated North" }];
  const groups = groupByProvider(items, (item) => item.provider);
  assert.deepEqual(groups.map((group) => [group.label, group.items.map((item) => item.id)]), [["Generated North", ["a", "c"]], ["Generated South", ["b"]]]);
  assert.deepEqual(groupByProvider([], () => "unused"), []);
  const rows = groupedRows([{ label: "Generated first", items: [items[1]!] }, { label: "Generated empty", items: [] }, ...groups]);
  assert.deepEqual(rows.map((row) => row.kind === "heading" ? `# ${row.label} (${row.count})` : row.item.id),
    ["# Generated first (1)", "b", "# Generated North (2)", "a", "c", "# Generated South (1)", "b"]);
});

test("picker rows group a blank filter by provider and rank a typed one without headings", () => {
  const north = entry(generated("north.generated-twin", "Generated Twin", { source: "hosted", providerId: "generated-north" }), "Generated North");
  const south = entry(generated("south.generated-twin", "Generated Twin", { source: "local", providerId: "generated-south" }), "Generated South");
  const other = entry(generated("north.generated-solo", "Generated Solo", { source: "hosted", providerId: "generated-north" }), "Generated North");
  const inspect = entry(generated("south.generated-twin", "Generated Twin", { source: "local", providerId: "generated-south" }), "Generated South", { key: "readiness:south.generated-twin", name: "Inspect / Generated Twin" });
  const pinned = [{ key: "", name: "Automatic", description: "Generated pinned choice" }];
  const input = { pinned, models: [north, south, other], actions: [inspect], actionsLabel: "Generated checks" };

  assert.deepEqual(shape(pickerRows({ ...input, filter: "  " })),
    ["", "# Generated North (2)", "north.generated-twin", "north.generated-solo", "# Generated South (1)", "south.generated-twin", "# Generated checks (1)", "readiness:south.generated-twin"]);
  assert.deepEqual(shape(pickerRows({ ...input, filter: "twin" })), ["north.generated-twin", "south.generated-twin", "readiness:south.generated-twin"]);
  assert.deepEqual(shape(pickerRows({ ...input, filter: "twin south" })), ["south.generated-twin", "readiness:south.generated-twin"], "the provider name is searched");
  assert.deepEqual(shape(pickerRows({ ...input, filter: "solo generated" })), ["north.generated-solo"], "every word must match, in any order");
  assert.deepEqual(shape(pickerRows({ ...input, filter: "auto" })), [""]);
  assert.deepEqual(pickerRows({ ...input, filter: "generated-absent" }), []);
  assert.deepEqual(shape(pickerRows({ models: [north], filter: "" })), ["# Generated North (1)", "north.generated-twin"], "no heading for missing actions");
});

test("the picker cursor skips provider headings and stops at both ends", () => {
  const rows = pickerRows({ models: [entry(generated("a", "Generated A"), "Generated North"), entry(generated("b", "Generated B"), "Generated South"), entry(generated("c", "Generated C"), "Generated South")], filter: "" });
  assert.deepEqual(shape(rows), ["# Generated North (1)", "a", "# Generated South (2)", "b", "c"]);
  assert.equal(cursorIndex(rows, null), 1);
  assert.equal(cursorIndex(rows, "c"), 4);
  assert.equal(cursorIndex(rows, "generated-absent"), 1);
  assert.equal(cursorIndex([], "a"), -1);
  assert.equal(moveCursor(rows, 1, 1), 3);
  assert.equal(moveCursor(rows, 3, -1), 1);
  assert.equal(moveCursor(rows, 1, -1), 1);
  assert.equal(moveCursor(rows, 4, 1), 4);
  assert.equal(moveCursor(rows, 1, 5), 4);
  assert.equal(moveCursor(rows, 4, -5), 1);
  assert.equal(moveCursor([], -1, 1), -1);
});

test("a model's provider name comes from the profile catalogue, then from its source", () => {
  const catalogue: ModelCatalogue = { models: [], providers: [
    { id: "local:generated-endpoint", endpointId: "generated-endpoint", name: "Generated endpoint name", source: "local", scope: "local", status: "connected", diagnostic: null, enabled: true },
  ] };
  assert.equal(modelProviderName(generated("kupo", "Kupo", { synthetic: true }), catalogue), "Moguri");
  assert.equal(modelProviderName(generated("generated-copilot", "Generated"), catalogue), "GitHub Copilot");
  assert.equal(modelProviderName(generated("local.generated-endpoint.m", "Generated", { source: "local", providerId: "generated-endpoint" }), catalogue), "Generated endpoint name");
  assert.equal(modelProviderName(generated("local.generated-other.m", "Generated", { source: "local", providerId: "generated-other" }), catalogue), "generated-other");
  assert.equal(modelProviderName(generated("local.m", "Generated", { source: "local" })), "Local");
  assert.equal(modelProviderName(generated("openrouter.m", "Generated", { source: "hosted", providerId: "openrouter" })), "OpenRouter");
  assert.equal(modelProviderName(generated("hosted.m", "Generated", { source: "hosted", providerId: "generated-unknown" })), "Hosted account");
});

test("the TUI model picker filters as you type, clears with Esc before closing, and Enter selects the highlighted provider's offering", {
  timeout: ciTime(40_000),
}, async () => {
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text" }), endpoint = await fixtureProvider({ modelId: "generated-twin-upstream", exposeModels: true });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  const copilot = sdk.getState().snapshot!.provider.models.find((model) => model.id === fixture.modelId)!;
  const settings = sdk.settings.get()!, twin = localModelId("generated-twin-source", endpoint.modelId);
  await sdk.settings.update({ ...settings.values, localModels: [{ id: "generated-twin-source", name: "Generated twin endpoint", enabled: true, baseUrl: `${endpoint.baseUrl}/v1`, auth: "none",
    models: [{ id: endpoint.modelId, name: copilot.name, contextWindow: fixture.contextWindow, maxTokens: 128, imageInput: false }] }] }, settings.revision);
  await waitFor(() => sdk.getState().snapshot?.provider.models.some((model) => model.id === twin));
  const terminal = await createTestRenderer({ width: 120, height: 48, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer);
  // The main pane only: the sidebar sits left of the first vertical rule on each line.
  const frame = () => terminal.captureCharFrame().split("\n").map((line) => line.slice(line.indexOf("│") + 1)).join(" ").replace(/\s+/g, " ");
  const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 30)); await terminal.flush(); };
  const until = async (read: () => boolean, what: string) => {
    const deadline = Date.now() + ciTime(8000);
    do { await settle(); if (read()) return; } while (Date.now() < deadline);
    throw new Error(`The generated model picker never showed ${what}:\n${terminal.captureCharFrame()}`);
  };
  const open = async () => { terminal.mockInput.pressKey("m", { ctrl: true }); await waitTuiFrame(terminal, "Type to filter by model, provider or AI lab."); };
  const chosen = async (id: string) => { await waitFor(() => fixture.session().controls.modelId === id); await waitTuiFrame(terminal, "Write a prompt"); };
  const marked = () => frame().split(`* ${copilot.name}`).length - 1;
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await waitTuiFrame(terminal, "Write a prompt");

    await open();
    assert.match(frame(), /--- GitHub Copilot \(1\) ---/);
    assert.match(frame(), /--- Generated twin endpoint \(1\) ---/);
    assert.match(frame(), /--- Moguri \(1\) ---/);
    assert.match(frame(), new RegExp(`--- GitHub Copilot \\(1\\) --- .*${copilot.name} \\d+ context tokens / GitHub Copilot --- Generated twin endpoint \\(1\\) --- ${copilot.name} \\d+ context tokens / Generated twin endpoint`),
      "the same model name is listed under both providers");
    assert.match(frame(), /--- Runtime checks \(2\) ---/);
    assert.equal(marked(), 0, "no model is selected yet");

    await terminal.mockInput.typeText("twin");
    await waitTuiFrame(terminal, "Filter: twin_");
    assert.doesNotMatch(frame(), /--- .* ---/, "a typed filter lists matches without headings");
    assert.match(frame(), /context tokens \/ Generated twin endpoint/);
    assert.doesNotMatch(frame(), /context tokens \/ GitHub Copilot/);
    assert.equal(frame().split("context tokens").length - 1, 1);

    await terminal.mockInput.typeText("zz");
    await waitTuiFrame(terminal, "No models match");
    terminal.mockInput.pressEnter(); await settle();
    assert.equal(fixture.session().controls.modelId, null, "Enter on an empty result selects nothing");
    terminal.mockInput.pressBackspace(); terminal.mockInput.pressBackspace();
    await waitTuiFrame(terminal, "Filter: twin_");
    await until(() => !frame().includes("No models match"), "the matches again after Backspace");

    terminal.mockInput.pressEscape();
    await waitTuiFrame(terminal, "--- GitHub Copilot (1) ---");
    assert.match(frame(), /Select an available model/, "the first Esc only clears the filter");
    assert.doesNotMatch(frame(), /Filter:/);

    await terminal.mockInput.typeText("kupo");
    await waitTuiFrame(terminal, "Filter: kupo_");
    assert.doesNotMatch(frame(), /context tokens/, "j and k are filter text, not movement");
    terminal.mockInput.pressEscape(); await waitTuiFrame(terminal, "--- GitHub Copilot (1) ---");
    terminal.mockInput.pressEscape(); await waitTuiFrame(terminal, "Write a prompt");
    assert.equal(fixture.session().controls.modelId, null, "the second Esc closes without selecting");

    await open();
    await terminal.mockInput.typeText("twin"); await waitTuiFrame(terminal, "Filter: twin_");
    terminal.mockInput.pressEnter();
    await chosen(twin);

    await open();
    assert.equal(marked(), 1, "only the selected provider's offering is marked");
    assert.match(frame(), new RegExp(`--- Generated twin endpoint \\(1\\) --- .*\\* ${copilot.name}`));
    terminal.mockInput.pressEnter();
    await chosen(fixture.modelId);

    await open();
    assert.match(frame(), new RegExp(`--- GitHub Copilot \\(1\\) --- .*\\* ${copilot.name} .*--- Generated twin endpoint`));
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await chosen(twin);

    await open();
    for (let step = 0; step < 6; step++) terminal.mockInput.pressArrow("up");
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressArrow("down"); terminal.mockInput.pressArrow("up"); terminal.mockInput.pressEnter();
    await chosen(twin);
    await open();
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await chosen(KUPO_MODEL_ID);
    assert.equal(fixture.requests.length + endpoint.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, async () => { try { await fixture.close(); } finally { await endpoint.close(); } }); }
});

test("the Kupo decision model picker filters the same way and keeps Automatic first", {
  timeout: ciTime(60_000),
}, async () => {
  const fixture = await routedFixture({ configured: false, legacy: false, thirdModelId: "generated-decider-api" }), { sdk } = fixture;
  await sdk.routing.configure({ ...defaultKupoSettings(), approvedModelIds: [fixture.modelId, fixture.solverId] }, sdk.settings.get()!.revision);
  await fixture.select(); await sdk.refresh();
  const terminal = await createTestRenderer({ width: 96, height: 42, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), policy = () => sdk.routing.policy() as { decisionModelId?: string | null };
  const frame = () => terminal.captureCharFrame().replace(/\s+/g, " ");
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk, initialSessionId: fixture.sessionId })));
    await waitTuiFrame(terminal, "F11 routing");
    terminal.mockInput.pressKey("F11");
    await waitTuiFrame(terminal, "Decision model: Automatic");
    for (let step = 0; step < 4; step++) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "* Automatic");
    assert.match(frame(), /\* Automatic .*--- .* \(\d+\) ---/, "Automatic stays above the provider headings");

    await terminal.mockInput.typeText("routed third");
    await waitTuiFrame(terminal, "Filter: routed third_");
    assert.doesNotMatch(frame(), /Automatic Kupo picks|--- .* ---/);
    assert.match(frame(), /\[!\] Decisions run on the local model/, "the first match is highlighted and shows its warning");
    assert.equal(policy().decisionModelId ?? null, null, "filtering saves nothing");

    terminal.mockInput.pressEscape();
    await waitTuiFrame(terminal, "* Automatic");
    assert.match(frame(), /Kupo decision model/, "the first Esc only clears the filter");
    await terminal.mockInput.typeText("generated-absent");
    await waitTuiFrame(terminal, "No models match");
    for (let step = 0; step < "generated-absent".length; step++) terminal.mockInput.pressBackspace();
    await terminal.mockInput.typeText("third");
    await waitTuiFrame(terminal, "Filter: third_");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Kupo now decides with Generated routed third.");
    assert.equal(policy().decisionModelId, fixture.thirdId);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});
