import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { MoguriSdk } from "@moguri-dev/sdk";
import { setupFixture, waitFor } from "./fixture.ts";
import { closeTui } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";

test("native TUI idle Hold reviews a schedule and Automations sends only the original prompt", { skip: process.platform !== "darwin" }, async () => {
  const fixture = await setupFixture({ responseMode: "text", maxOutputTokens: 128 }), sdk = await new MoguriSdk(fixture.service.connection).ready();
  await fixture.configure(); await sdk.refresh();
  const terminal = await createTestRenderer({ width: 120, height: 45, kittyKeyboard: true, useMouse: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  const until = async (text: string) => {
    const deadline = Date.now() + ciTime(8000);
    do { await new Promise((resolve) => setTimeout(resolve, 15)); await terminal.flush(); if (terminal.captureCharFrame().includes(text)) return; } while (Date.now() < deadline);
    throw new Error(`TUI did not render ${text}:\n${terminal.captureCharFrame()}`);
  };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk }))); await until("Write a prompt");
    await terminal.mockInput.typeText("Generated scheduled TUI original."); terminal.mockInput.pressEnter({ ctrl: true });
    await until("Send now instead of scheduling?");
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await until("5 minutes"); terminal.mockInput.pressEnter();
    await waitFor(() => fixture.service.controller.snapshot().scheduledPrompts[0]?.status === "scheduled");
    await until("not sent"); assert.equal(fixture.requests.length, 0); assert.equal(fixture.session().messages.length, 0);
    await terminal.mockInput.typeText("Generated preserved TUI draft.");
    terminal.mockInput.pressKey("F9"); await until("Automations / Scheduled prompts"); terminal.mockInput.pressEnter();
    await waitFor(() => fixture.requests.length === 1); await fixture.terminal();
    terminal.mockInput.pressEscape(); await until("Generated preserved TUI draft.");
    assert.equal(fixture.session().draft.text, "Generated preserved TUI draft.");
    assert.equal(fixture.service.controller.snapshot().scheduledPrompts[0]?.status, "admitted");
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("native TUI Automations lists a chat's timer with its chat and cancels only that wait", { skip: process.platform !== "darwin" }, async () => {
  const fixture = await setupFixture({ responseMode: "text" }), sdk = await new MoguriSdk(fixture.service.connection).ready();
  await fixture.configure(); await sdk.refresh();
  const watches = () => fixture.service.controller.snapshot().watches ?? [];
  for (const note of ["Generated first timer.", "Generated second timer."]) {
    await sdk.watches.create(fixture.sessionId, { kind: "timer", delayMinutes: 120, note });
  }
  const terminal = await createTestRenderer({ width: 140, height: 45, kittyKeyboard: true, useMouse: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  const until = async (text: string) => {
    const deadline = Date.now() + ciTime(8000);
    do { await new Promise((resolve) => setTimeout(resolve, 15)); await terminal.flush(); if (terminal.captureCharFrame().includes(text)) return; } while (Date.now() < deadline);
    throw new Error(`TUI did not render ${text}:\n${terminal.captureCharFrame()}`);
  };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk }))); await until("Write a prompt");
    terminal.mockInput.pressKey("F9"); await until("Waiting:"); await until("Open chat /"); await until("due ");
    assert.match(terminal.captureCharFrame(), /Timer \/ Scheduled \/ New session \/ due/);
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await waitFor(() => watches().filter((watch) => watch.status === "cancelled").length === 1);
    assert.equal(watches().length, 2); assert.equal(fixture.requests.length, 0);
    // The list ignores keys until the cancellation settles, so press Up until the selection moves.
    for (const deadline = Date.now() + ciTime(8000); !terminal.captureCharFrame().includes("▶ Open chat /");) {
      assert.ok(Date.now() < deadline, `The waits list took no keys after the cancellation:\n${terminal.captureCharFrame()}`);
      terminal.mockInput.pressArrow("up"); await new Promise((resolve) => setTimeout(resolve, 50)); await terminal.flush();
    }
    terminal.mockInput.pressEnter(); await until("Write a prompt");
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});
