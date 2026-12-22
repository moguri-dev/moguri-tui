import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { decisionTime, finishedKupoDecisions, TuiApp } from "../apps/tui/src/App.tsx";
import { defaultKupoSettings, KUPO_MODEL_ID, MoguriSdk, type RoutingTurn, type Session } from "@moguri-dev/sdk";
import { setupFixture } from "./fixture.ts";
import { routedFixture } from "./fixtures/single-routing.ts";
import { closeTui, waitTuiFrame } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";

test("actual TUI keeps Kupo's exact window and rejects manual thinking without inference", {
  skip: process.platform !== "darwin", timeout: 20_000,
}, async () => {
  const fixture = await setupFixture({ reasoning: true, contextWindow: 32768, maxOutputTokens: 512, responseMode: "text" });
  const sdk = await new MoguriSdk(fixture.service.connection).ready();
  await sdk.sessions.selectModel(fixture.sessionId, KUPO_MODEL_ID);
  const terminal = await createTestRenderer({ width: 120, height: 42, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer);
  const frameUntil = async (text: string) => {
    const deadline = Date.now() + ciTime(8000);
    do {
      await new Promise((resolve) => setTimeout(resolve, 15));
      await terminal.flush();
      if (terminal.captureCharFrame().includes(text)) return;
    } while (Date.now() < deadline);
    throw new Error(`TUI pooled controls did not acknowledge ${text}:\n${terminal.captureCharFrame()}`);
  };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await frameUntil("Write a prompt");
    for (const [command, acknowledgement] of [
      ["/context-window 24577", "Context window set to 24,577"],
      ["/thinking high", "chosen automatically"],
    ] as const) {
      await terminal.mockInput.typeText(command);
      terminal.mockInput.pressEnter();
      await frameUntil(acknowledgement);
    }
    assert.equal(fixture.session().controls.modelId, KUPO_MODEL_ID);
    assert.deepEqual(fixture.session().controls.modelOptions, { contextWindow: 24577 });
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("a finished turn's routing decision follows its last message, and a running one waits", () => {
  const decision = { modelId: "generated-decider", location: "local" as const, latencyMs: 7300, warnings: [] };
  const routing = (turnId: string, change: Partial<RoutingTurn> = {}) => ({ sessionId: "generated-session", turnId, decision, ...change }) as RoutingTurn;
  const messages = [["one", "t1"], ["two", "t1"], ["three", "t2"], ["four", "t3"]].map(([id, turnId]) => ({ id, turnId })) as Session["messages"];
  const session = { id: "generated-session", turnId: "t3", messages };
  const decided = finishedKupoDecisions(session, [routing("t1"), routing("t2", { decision: undefined }), routing("t3"), routing("t2", { sessionId: "generated-other" }), routing("t4")]);
  assert.deepEqual([...decided], [["two", decision]]);
  assert.equal(finishedKupoDecisions(undefined, [routing("t1")]).size, 0);
  assert.deepEqual([decisionTime(240), decisionTime(7300)], ["240 ms", "7.3 s"]);
});

test("the TUI chooses Kupo's decision model, warns about a local one before saving, and shows the warning on the finished turn", {
  skip: process.platform !== "darwin", timeout: ciTime(60_000),
}, async () => {
  const fixture = await routedFixture({ configured: false, legacy: false, thirdModelId: "generated-decider-api" }), { sdk } = fixture;
  fixture.thirdOptions!.replyText = JSON.stringify({ pattern: "single", modelId: fixture.solverId, complexity: "simple", taskKind: "substantive", confidence: 0.95, reason: "Generated decision." });
  await sdk.routing.configure({ ...defaultKupoSettings(), approvedModelIds: [fixture.modelId, fixture.solverId] }, sdk.settings.get()!.revision);
  await fixture.select(); await sdk.refresh();
  const terminal = await createTestRenderer({ width: 96, height: 42, kittyKeyboard: true, exitOnCtrlC: false });
  const root = createRoot(terminal.renderer), policy = () => sdk.routing.policy() as { decisionModelId?: string | null };
  const frame = () => terminal.captureCharFrame().replace(/\s+/g, " ");
  const down = async (until: string) => {
    for (let step = 0; step < 12 && !frame().includes(until); step++) { terminal.mockInput.pressArrow("down"); await new Promise((resolve) => setTimeout(resolve, 30)); await terminal.flush(); }
    assert.ok(frame().includes(until), `The generated picker never reached ${until}:\n${terminal.captureCharFrame()}`);
  };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk, initialSessionId: fixture.sessionId })));
    await waitTuiFrame(terminal, "F11 routing");
    terminal.mockInput.pressKey("F11");
    await waitTuiFrame(terminal, "Decision model: Automatic");
    for (let step = 0; step < 4; step++) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "* Automatic");
    assert.doesNotMatch(frame(), /\[!\]/, "Automatic carries no warning");
    assert.match(frame(), /Generated routed third Local, usually slower \/ ready in Local/);
    await down('[!] Decisions run on the local model "local.generated-routed-third.');
    assert.match(frame(), /usually slower than small hosted ones, so each routed turn may wait longer before it starts\./);
    assert.equal(policy().decisionModelId ?? null, null, "highlighting a model saves nothing");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Kupo now decides with Generated routed third.");
    assert.equal(policy().decisionModelId, fixture.thirdId);

    await fixture.send("Generated task for the chosen decision model."); await fixture.terminal(); await sdk.refresh();
    await waitTuiFrame(terminal, "Kupo decided with Generated routed third (local) in");
    assert.match(frame(), /\[!\] Decisions run on the local model .* This decision took/);
    assert.equal(fixture.third!.requests.length, 1);

    terminal.mockInput.pressKey("F11");
    await waitTuiFrame(terminal, "Decision model: Generated routed third");
    for (let step = 0; step < 4; step++) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "* Generated routed third");
    for (let step = 0; step < 6; step++) terminal.mockInput.pressArrow("up");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Kupo picks its own decision model again.");
    assert.equal(policy().decisionModelId, null);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});
