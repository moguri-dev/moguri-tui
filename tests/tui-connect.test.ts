import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { HOSTED_PROVIDERS, MoguriSdk, type Snapshot } from "@moguri-dev/sdk";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { connectRows } from "../apps/tui/src/connect.ts";
import { setupFixture } from "./fixture.ts";
import { closeTui, waitTuiFrame } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";

test("the provider list has every provider once per way to connect it, by name, and marks the connected ones", () => {
  const rows = connectRows(undefined), names = rows.map((row) => row.name);
  assert.equal(rows.length, 1 + HOSTED_PROVIDERS.reduce((count, provider) => count + provider.methods.length, 0));
  for (const provider of HOSTED_PROVIDERS) assert.ok(names.some((name) => name.startsWith(`${provider.name}: `)), provider.name);
  assert.deepEqual(names, [...names].sort((left, right) => left.localeCompare(right, "en")));
  assert.ok(names.includes("GitHub Copilot: sign in") && names.includes("OpenRouter: sign in") && names.includes("OpenRouter: API key"));
  assert.match(rows.find((row) => row.name.startsWith("Amazon Bedrock"))!.description, /\/api-key bedrock REGION/);

  const connected = (copilot: string) => connectRows({ status: "connected", models: [], catalogue: { models: [], providers: [
    { id: "github-copilot", status: copilot }, { id: "openrouter", status: "connected", account: { credential: "api_key" } }] } } as unknown as Snapshot["provider"])
    .filter((row) => row.name.endsWith("[connected]")).map((row) => row.name);
  assert.deepEqual(connected("connected"), ["GitHub Copilot: sign in [connected]", "OpenRouter: API key [connected]"]);
  assert.deepEqual(connected("disconnected"), ["OpenRouter: API key [connected]"], "another provider's connection never marks Copilot");
});

test("Ctrl+L and /connect list providers without starting a sign-in, and a key provider opens the masked field", { timeout: ciTime(30_000) }, async () => {
  const fixture = await setupFixture(), sdk = await new MoguriSdk(fixture.service.connection).ready();
  const terminal = await createTestRenderer({ width: 120, height: 48, kittyKeyboard: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  const rows = connectRows(sdk.getState().snapshot?.provider);
  const choose = async (name: string) => {
    for (let step = rows.findIndex((row) => row.name.startsWith(name)); step > 0; step--) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
  };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk })));
    await waitTuiFrame(terminal, "Write a prompt");
    terminal.mockInput.pressKey("l", { ctrl: true });
    await waitTuiFrame(terminal, "Connect a provider");
    assert.match(terminal.captureCharFrame(), /Amazon Bedrock: API key/);
    assert.equal(sdk.getState().snapshot!.provider.login ?? null, null, "opening the list starts no sign-in");
    await choose("Anthropic API");
    await waitTuiFrame(terminal, "Anthropic API API key");
    terminal.mockInput.pressEscape(); await waitTuiFrame(terminal, "Shared Moguri SDK settings");
    terminal.mockInput.pressEscape(); await waitTuiFrame(terminal, "Write a prompt");

    await terminal.mockInput.typeText("/connect"); terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Connect a provider");
    await choose("Amazon Bedrock");
    await waitTuiFrame(terminal, "/api-key bedrock REGION with your own values");
    assert.equal(sdk.getState().snapshot!.provider.login ?? null, null);
    assert.equal(fixture.requests.length, 0);
  } finally { await closeTui(root, terminal, sdk, () => fixture.close()); }
});
