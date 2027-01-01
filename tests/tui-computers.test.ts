import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createElement } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { MoguriSdk, type HostView } from "@moguri-dev/sdk";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { computerRows } from "../apps/tui/src/computers.ts";
import { setupFixture, waitFor } from "./fixture.ts";
import { closeTui, waitTuiFrame } from "./fixtures/tui-client.ts";
import { ciTime } from "./fixtures/time-scale.ts";

test("computers come first, then every chat with the computer it is on; one that is gone keeps its last known chats", () => {
  const session = (id: string, status: string, updatedAt: string) => ({ id, status, updatedAt, title: `Generated ${id}`, kind: "main", projectId: null, pendingApproval: null, pendingQuestionId: null });
  const view = (name: string | null, status: string, sessions: unknown[]) => ({ host: name ? { id: name, name, address: `https://${name}.example.invalid` } : null, status,
    error: status === "disconnected" ? "Generated outage." : null, snapshot: { attention: [], projects: [], sessions } }) as unknown as HostView;
  const rows = computerRows([view(null, "connected", [session("near", "idle", "2030-01-02T00:00:00Z")]), view("attic", "disconnected", [session("far", "waiting_input", "2030-01-01T00:00:00Z")])], "attic");
  assert.deepEqual(rows.map((row) => row.name), ["  This computer: connected", "* attic: cannot be reached", "! Generated far", "  Generated near"]);
  assert.equal(rows[1]!.description, "Generated outage.");
  assert.match(rows[2]!.description, /^attic \/ No project \/ .+ \/ last known$/);
  assert.deepEqual(JSON.parse(rows[2]!.value), { hostId: "attic", sessionId: "far" });
});

test("/computers opens a chat on a paired computer, sends there, keeps this computer's client and comes back", { timeout: ciTime(60_000) }, async () => {
  const far = await setupFixture({ responseMode: "text", replyText: "Generated far reply." }), near = await setupFixture({ responseMode: "text", replyText: "Generated near reply." });
  await far.configure(); await near.configure(); await far.send("Generated far goal."); await far.terminal();
  const farSdk = await new MoguriSdk(far.service.connection).ready(), sdk = await new MoguriSdk(near.service.connection).ready(), access = farSdk.application.hostAccess;
  await access.configure({ enabled: true }, (await access.status()).revision);
  await sdk.hosts.pair(`http://127.0.0.1:${(await access.status()).listening!.port}`, (await access.pair()).code, { name: "Attic", clientName: "Generated laptop" });
  const terminal = await createTestRenderer({ width: 140, height: 48, kittyKeyboard: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  const type = async (text: string) => { await terminal.mockInput.typeText(text); terminal.mockInput.pressEnter(); };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk, initialSessionId: near.sessionId })));
    await waitTuiFrame(terminal, "Write a prompt");
    await type("/computers");
    await waitTuiFrame(terminal, "Attic: connected");
    assert.match(terminal.captureCharFrame(), /\* This computer: connected/);
    terminal.mockInput.pressArrow("down"); terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Working on Attic");
    assert.match(terminal.captureCharFrame(), / on Attic/);
    assert.equal(sdk.getState().status, "connected", "this computer's client stays open");

    await type("/computers");
    await waitTuiFrame(terminal, "* Attic: connected");
    for (let step = computerRows([{ host: null, sdk, status: "connected", error: null, snapshot: sdk.getState().snapshot }, { host: { id: "attic", name: "Attic" }, sdk: farSdk, status: "connected", error: null, snapshot: farSdk.getState().snapshot }] as unknown as HostView[], "attic")
      .findIndex((row) => row.value.includes(far.sessionId)); step > 0; step--) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Generated far reply.");
    await type("Generated message from the laptop.");
    await waitFor(() => far.session().messages.some((message) => message.text === "Generated message from the laptop."));
    assert.equal(near.session().messages.length, 0);
    await far.terminal();

    await type("/hosts");
    await waitTuiFrame(terminal, "Attic (");
    terminal.mockInput.pressEscape();
    await waitTuiFrame(terminal, "Write a prompt");
    await type("/computers here");
    await waitTuiFrame(terminal, "Back on this computer.");
    assert.doesNotMatch(terminal.captureCharFrame(), / on Attic/);
  } finally { farSdk.disconnect(); await closeTui(root, terminal, sdk, async () => { await near.close(); await far.close(); }); }
});

test("a chat takes typing as soon as it is on screen, while it is still being marked read", { timeout: ciTime(60_000) }, async () => {
  const fixture = await setupFixture({ responseMode: "text", replyText: "Generated finished reply." });
  await fixture.configure(); await fixture.send("Generated finished goal."); await fixture.terminal();
  const sdk = await new MoguriSdk(fixture.service.connection).ready(), other = (await sdk.sessions.create(null)).id!;
  const terminal = await createTestRenderer({ width: 140, height: 48, kittyKeyboard: true, exitOnCtrlC: false }), root = createRoot(terminal.renderer);
  let release = () => {}, marking = 0;
  const held = new Promise<void>((resolve) => { release = resolve; }), acknowledge = sdk.attention.acknowledge.bind(sdk.attention), organize = sdk.sessions.organize.bind(sdk.sessions);
  sdk.attention.acknowledge = async (...args) => { marking++; await held; return acknowledge(...args); };
  sdk.sessions.organize = async (...args) => { marking++; await held; return organize(...args); };
  try {
    flushSync(() => root.render(createElement(TuiApp, { client: sdk, initialSessionId: other })));
    await waitTuiFrame(terminal, "Write a prompt");
    await terminal.mockInput.typeText("/computers"); terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "This computer: connected");
    const rows = computerRows([{ host: null, sdk, status: "connected", error: null, snapshot: sdk.getState().snapshot }], null);
    for (let step = rows.findIndex((row) => row.value.includes(fixture.sessionId)); step > 0; step--) terminal.mockInput.pressArrow("down");
    terminal.mockInput.pressEnter();
    await waitTuiFrame(terminal, "Generated finished reply.");
    await waitFor(() => marking);
    await terminal.mockInput.typeText("Generated early words.");
    await waitTuiFrame(terminal, "Generated early words.");
  } finally { release(); await closeTui(root, terminal, sdk, () => fixture.close()); }
});

test("moguri serve is the SDK's always-on command with its own usage and exit codes", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "apps/cli/src/main.ts", "serve", ...args], { encoding: "utf8", timeout: ciTime(30_000) });
  const help = run("--help"), wrong = run("--port", "80");
  assert.equal(help.status, 0, help.stderr); assert.match(help.stdout, /--pair +Print a one-time code/);
  assert.equal(wrong.status, 2); assert.match(wrong.stderr, /--port needs a number from 1024 to 65535/);
});
