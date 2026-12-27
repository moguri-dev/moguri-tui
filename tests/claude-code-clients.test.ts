import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import type { ClaudeInstallation, ModelInfo } from "@moguri-dev/sdk";
import { claudeCodeSummary, claudeUpdateOutcome, claudeUpdateRefusal, type ClaudeCodeStatus } from "../apps/cli/src/claude-code.ts";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { pickerRows, type PickerChoice, type PickerItem, type PickerRow } from "../apps/tui/src/model-picker.ts";
import { claudeCodeRows } from "../apps/tui/src/steering.ts";
import { waitFor } from "./fixture.ts";
import { claudeCodeFixture, generatedModels } from "./fixtures/claude-code.ts";
import { scriptPrograms } from "./fixtures/platform.ts";
import { ciTime } from "./fixtures/time-scale.ts";
import { closeTui } from "./fixtures/tui-client.ts";

const OLD = "claude-agent.claude-opus-9-1";
const before = { version: "9.0.1", models: generatedModels("claude-opus-9-1", "claude-opus-8") }, after = { version: "9.0.2", models: generatedModels("claude-opus-9-2", "claude-opus-9-1", "claude-opus-8") };
const installation = (change: Partial<ClaudeInstallation> = {}, update: Partial<ClaudeInstallation["update"]> = {}): ClaudeInstallation => ({ version: "9.0.1", latest: "9.0.2", channel: "latest", outdated: true, models: "reported", modelsDiagnostic: null,
  ...change, update: { method: "claude-update", command: "claude update", available: true, reason: null, running: false, last: null, ...update } });
const status = (value: ClaudeInstallation | null, change: Partial<ClaudeCodeStatus> = {}): ClaudeCodeStatus => ({ installation: value, automaticUpdates: false, diagnostic: null, checking: false, ...change });

test("a provider's older versions sit behind More models, and one in use or found by the filter stays listed", () => {
  const model = (id: string, older = false): ModelInfo => ({ id, name: `Generated ${id}`, contextWindow: 32768, imageInput: false, source: "hosted", providerId: "generated", ...(older ? { older } : {}) });
  const entry = (value: ModelInfo, provider = "North", current = false): PickerItem => ({ key: value.id, name: value.name, description: provider, provider, model: value, current });
  const shape = (rows: PickerRow<PickerChoice>[]) => rows.map((row) => row.kind === "heading" ? `# ${row.label} (${row.count})` : row.item.more ? row.item.name : row.item.key);
  const models = [entry(model("new")), entry(model("old", true)), entry(model("oldest", true)), entry(model("other"), "South")];
  assert.deepEqual(shape(pickerRows({ models, filter: "" })), ["# North (3)", "new", "+ More models (2)", "# South (1)", "other"]);
  assert.deepEqual(shape(pickerRows({ models, expanded: ["North"], filter: "" })), ["# North (3)", "new", "- More models (2)", "old", "oldest", "# South (1)", "other"]);
  const used = models.map((item) => item.key === "old" ? { ...item, current: true } : item);
  assert.deepEqual(shape(pickerRows({ models: used, filter: "" })), ["# North (3)", "new", "old", "+ More models (1)", "# South (1)", "other"]);
  assert.deepEqual(shape(pickerRows({ models: used.filter((item) => item.key !== "oldest"), filter: "" })), ["# North (2)", "new", "old", "# South (1)", "other"], "nothing is left to show");
  assert.deepEqual(shape(pickerRows({ models, favorites: ["oldest"], filter: "" })).slice(0, 4), ["# Starred (1)", "oldest", "# North (3)", "new"], "a starred older version is one step away");
  assert.deepEqual(shape(pickerRows({ models, filter: "oldest" })), ["oldest"]);
});

test("the Claude Code screen says why an update cannot run and what the last one did", () => {
  assert.equal(claudeUpdateRefusal(status(installation())), null);
  assert.equal(claudeUpdateRefusal(status(installation({ latest: null, outdated: false }))), null, "an unknown newest version does not block the updater");
  assert.match(claudeUpdateRefusal(status(installation({ latest: "9.0.1", outdated: false })))!, /already the newest version of the latest channel/);
  assert.match(claudeUpdateRefusal(status(installation({}, { running: true })))!, /already being updated/);
  assert.match(claudeUpdateRefusal(status(null, { diagnostic: "Generated: not found." }))!, /^Generated: not found\. Nothing was updated\.$/);
  const manual = status(installation({}, { method: "manual", available: false, reason: "Generated administrator reason.", command: "sudo generated upgrade" }));
  assert.equal(claudeUpdateRefusal(manual), "Generated administrator reason. Run it yourself: sudo generated upgrade");
  assert.match(claudeCodeSummary(manual), /Claude Code 9\.0\.1 \(outdated\)\nNewest: 9\.0\.2 \(latest channel\)\nMoguri cannot run the update: Generated administrator reason\.\nRun it yourself: sudo generated upgrade/);
  assert.deepEqual(claudeCodeRows(manual).map((row) => [row.name, Boolean(row.reason)]), [["Update Claude Code to 9.0.2 [unavailable]", true], ["Automatic updates: off", false], ["Read the version and models again", false]]);
  assert.match(claudeCodeSummary(status(installation({ models: "aliases", modelsDiagnostic: "Generated list failure." }))), /only the model families\. Generated list failure\./);
  const last = { from: "9.0.1", to: "9.0.1", at: "2026-01-05T10:00:00.000Z", automatic: true };
  assert.match(claudeUpdateOutcome({ ...last, outcome: "failed", error: "Generated updater error." }), /9\.0\.1 failed\..*by itself\. Generated updater error\.$/);
  assert.match(claudeUpdateOutcome({ ...last, outcome: "updated", to: "9.0.2", error: null, automatic: false }), /^Claude Code was updated from 9\.0\.1 to 9\.0\.2\.$/);
});

test("the built CLI reads, updates and automatically updates Claude Code, and shows a failed or unconfirmed update", { timeout: ciTime(90_000), ...scriptPrograms }, async () => {
  const fixture = await claudeCodeFixture({ ...before, agents: null, update: { code: 3, output: "generated updater failure" } }), { sdk } = fixture;
  const execute = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [resolve("dist/cli.mjs"), "models", "claude", ...args], {
    env: { ...process.env, MOGURI_STATE_DIR: join(fixture.directory, "state"), MOGURI_PROFILE_ID: sdk.profileId }, timeout: ciTime(30_000) })).stdout) as { installation: ClaudeInstallation; automaticUpdates: boolean; notice: string | null };
  const updates = async () => (await fixture.calls()).filter((call) => call === "update").length;
  try {
    const read = await execute();
    assert.deepEqual([read.installation.version, read.installation.latest, read.automaticUpdates], ["9.0.1", "9.0.2", false]);
    assert.match(read.notice!, /9\.0\.1 is outdated; 9\.0\.2 is available/);
    await assert.rejects(() => execute("update"), /could not list its running sessions.*--confirm-no-sessions/);
    assert.equal(await updates(), 0, "nothing ran without the confirmation");
    await assert.rejects(() => execute("update", "--confirm-no-sessions"), /Updating Claude Code 9\.0\.1 failed\..*code 3.*generated updater failure/);
    assert.equal(sdk.models.claudeInstallation()?.version, "9.0.1");

    await fixture.set({ ...before, update: { set: after } });
    assert.equal((await execute("update")).installation.version, "9.0.2");
    assert.ok(sdk.getState().snapshot!.provider.models.some((model) => model.id === OLD && model.older), "the new list is read without a restart");
    await assert.rejects(() => execute("update"), /already the newest version/);
    assert.equal(await updates(), 2);
    assert.equal((await execute("auto", "on")).automaticUpdates, true);
    assert.equal((await execute("auto", "off")).automaticUpdates, false);
    await assert.rejects(() => execute("auto", "maybe"), /auto on\|off/);
    assert.equal(fixture.requests.length, 0);
  } finally { sdk.disconnect(); await fixture.close(); }
});

test("the TUI lists exact versions, pins an older one, updates Claude Code after a confirmation and never replaces a model that is gone", { timeout: ciTime(90_000), ...scriptPrograms }, async () => {
  const fixture = await claudeCodeFixture({ ...before, agents: null, update: { code: 3, output: "generated updater failure" } }), { sdk } = fixture;
  const terminal = await createTestRenderer({ width: 140, height: 60, kittyKeyboard: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  const pane = () => terminal.captureCharFrame().split("\n").map((line) => line.slice(line.indexOf("│") + 1)).join(" ").replace(/\s+/g, " ");
  const shows = async (text: string) => {
    const deadline = Date.now() + ciTime(15_000);
    do { await new Promise((done) => setTimeout(done, 15)); await terminal.flush(); if (pane().includes(text)) return; } while (Date.now() < deadline);
    throw new Error(`The generated TUI never showed ${JSON.stringify(text)}:\n${terminal.captureCharFrame()}`);
  };
  const run = async (text: string) => { await shows("Write a prompt"); await terminal.mockInput.typeText(text); terminal.mockInput.pressEnter(); };
  const down = (steps: number) => { for (let step = 0; step < steps; step++) terminal.mockInput.pressArrow("down"); };
  const updates = async () => (await fixture.calls()).filter((call) => call === "update").length;
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await shows("Write a prompt"); terminal.mockInput.pressKey("m", { ctrl: true });
    await shows("+ More models (1)");
    assert.match(pane(), /9\.0\.1 is outdated; 9\.0\.2 is available.*\/models claude shows more\./);
    assert.match(pane(), /Claude Agent \/ Sonnet 9 .*Claude Agent \/ Opus 9\.1 /);
    assert.doesNotMatch(pane(), /Opus 8/);
    terminal.mockInput.pressEscape();

    await run("/models claude"); await shows("Claude Code on this computer");
    assert.match(pane(), /Installed: Claude Code 9\.0\.1 \(outdated\) Newest: 9\.0\.2 \(latest channel\).*Update Claude Code to 9\.0\.2 Runs claude update.*Automatic updates: off/);
    terminal.mockInput.pressEnter(); await shows("Is every Claude Code session closed?");
    assert.match(pane(), /▶ Do not update/);
    terminal.mockInput.pressEnter(); await shows("Claude Code on this computer");
    assert.equal(await updates(), 0);
    terminal.mockInput.pressEnter(); await shows("Is every Claude Code session closed?");
    down(1); terminal.mockInput.pressEnter();
    await shows("Updating Claude Code 9.0.1 failed."); await shows("generated updater failure");

    await fixture.set({ ...before, update: { set: after } });
    await shows("Update Claude Code to 9.0.2"); await waitFor(() => !sdk.models.claudeInstallation()?.update.running); await terminal.flush();
    terminal.mockInput.pressEscape(); await run("/models claude update");
    await shows("Claude Code was updated from 9.0.1 to 9.0.2."); await shows("Installed: Claude Code 9.0.2");
    down(1); terminal.mockInput.pressEnter(); await shows("Automatic updates: on");
    assert.equal(sdk.settings.get()?.values.claudeAgent?.autoUpdate, true);
    terminal.mockInput.pressEscape(); await run("/models claude auto off");
    await waitFor(() => sdk.settings.get()?.values.claudeAgent?.autoUpdate === false);

    await waitFor(() => sdk.getState().snapshot?.provider.models.some((model) => model.id === OLD));
    await shows("Write a prompt"); terminal.mockInput.pressKey("m", { ctrl: true }); await shows("+ More models (2)");
    await terminal.mockInput.typeText("opus 9.1"); await shows("Filter: opus 9.1_"); await shows("Claude Agent / Opus 9.1");
    terminal.mockInput.pressEscape(); await shows("+ More models (2)");
    for (let step = 0; step < 12 && !pane().includes("▶ + More models"); step++) { down(1); await new Promise((done) => setTimeout(done, 30)); await terminal.flush(); }
    terminal.mockInput.pressEnter(); await shows("- More models (2)"); await shows("Claude Agent / Opus 8");
    down(1); terminal.mockInput.pressEnter();
    await waitFor(() => fixture.session().controls.modelId === OLD);
    await shows("Write a prompt"); terminal.mockInput.pressKey("m", { ctrl: true });
    await shows("* Claude Agent / Opus 9.1"); await shows("+ More models (1)");
    terminal.mockInput.pressEscape();

    await fixture.set({ ...after, models: generatedModels("claude-opus-9-2") }); await sdk.models.refresh();
    await shows("Write a prompt"); await waitFor(() => !sdk.getState().snapshot?.provider.models.some((model) => model.id === OLD));
    await run("Generated prompt for a version that is gone."); await shows("Claude Code no longer offers claude-opus-9-1 for your account.");
    assert.equal(fixture.session().controls.modelId, OLD, "no other model was selected");
    assert.equal(fixture.session().turnId, null);
    terminal.mockInput.pressKey("m", { ctrl: true }); await shows(`This chat's model ${OLD} is not offered now.`);
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});
