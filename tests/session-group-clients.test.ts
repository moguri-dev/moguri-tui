import assert from "node:assert/strict";
import test from "node:test";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { MoguriSdk, executeSlash, type SessionGroupOverview } from "@moguri-dev/sdk";
import { createElement } from "react";
import { Renderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { TuiApp } from "../apps/tui/src/App.tsx";
import { setupFixture, waitFor } from "./fixture.ts";
import { waitTuiFrame } from "./fixtures/tui-client.ts";

test("the CLI and /group show the shared group overview and stop only after review", { skip: process.platform !== "darwin" }, async () => {
  const fixture = await setupFixture(), sdk = await new MoguriSdk(fixture.service.connection).ready();
  const execute = (args: string[]) => promisify(execFile)(process.execPath, ["--import", "tsx", resolve("apps/cli/src/main.ts"), ...args],
    { env: { ...process.env, MOGURI_STATE_DIR: join(fixture.directory, "state") } });
  try {
    await fixture.configure(); await sdk.refresh();
    const projectId = fixture.session().projectId, group = await sdk.sessions.group(projectId, "Generated CLI group");
    const idle = await sdk.sessions.create(projectId, "Generated idle group chat");
    for (const id of [fixture.sessionId, idle.id!]) await sdk.sessions.organize(id, { groupId: group.id! });
    await fixture.send("generated slow group CLI turn"); await waitFor(() => fixture.requests.length === 1 && fixture.session().turnId);
    const listed = JSON.parse((await execute(["group", "list", "--project", projectId])).stdout);
    assert.deepEqual(listed.map((entry: { id: string }) => entry.id), [group.id]);
    const shown = (await execute(["group", "show", group.id!])).stdout;
    assert.match(shown, /Group Generated CLI group .*: 2 chats/);
    assert.match(shown, /\[Running\]/); assert.match(shown, /Generated idle group chat \[Idle\]/);
    const json = JSON.parse((await execute(["group", "show", group.id!, "--json"])).stdout);
    // Running time is live, so only the clock-dependent fields may differ between two reads.
    const stable = (value: SessionGroupOverview) => ({ ...value, observedAt: null, wallMs: null, elapsedMs: null, members: value.members.map((member) => ({ ...member, elapsedMs: null })) });
    assert.deepEqual(stable(json), stable(await sdk.sessionGroups.overview(group.id!)), "every client reads the same service overview");
    const slash = await executeSlash(sdk, fixture.sessionId, "/group", "tui");
    assert.equal(slash.kind, "text"); assert.match((slash as { text: string }).text, /Group Generated CLI group/);
    const review = (await execute(["group", "stop", group.id!])).stdout;
    assert.match(review, /will stop running and queued work in 2 chats[\s\S]*\(nothing to stop\)[\s\S]*run moguri group stop \S+ --digest ([a-f0-9]{12})/);
    assert.ok(fixture.session().turnId, "a review alone stops nothing");
    await assert.rejects(() => execute(["group", "stop", group.id!, "--digest", "0".repeat(12)]), /changed since that review|token is wrong/);
    const token = review.match(/--digest ([a-f0-9]{12})/)![1]!;
    const stopped = (await execute(["group", "stop", group.id!, "--digest", token])).stdout;
    assert.match(stopped, /Last Stop group/);
    await waitFor(() => fixture.session().turnId === null);
    let settled = await sdk.sessionGroups.overview(group.id!);
    for (const deadline = Date.now() + 20_000; !settled.lastStop?.settled && Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 20))) settled = await sdk.sessionGroups.overview(group.id!);
    const outcome = (await execute(["group", "show", group.id!])).stdout;
    assert.match(outcome, /Generated idle group chat: Already idle/); assert.match(outcome, /New session: Stopped/);
    assert.equal(fixture.requests.length, 1);
  } finally { sdk.disconnect(); await fixture.close(); }
});

test("/pr, /diff and /orchestrator work per repository in a group chat", { skip: process.platform !== "darwin" }, async () => {
  const fixture = await setupFixture(), sdk = await new MoguriSdk(fixture.service.connection).ready();
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=Generated", "-c", "user.email=generated@example.invalid", "-c", "commit.gpgsign=false", ...args]);
  try {
    const names = ["generated-api", "generated-web"], members: string[] = [];
    for (const name of names) {
      const path = join(fixture.directory, name); await mkdir(path); await writeFile(join(path, `${name}.txt`), "Generated source.\n");
      git(path, "init", "-q", "-b", "main"); git(path, "add", "."); git(path, "commit", "-q", "-m", "Generated base");
      members.push((await sdk.projects.add(path)).id!);
    }
    const folder = (await sdk.projects.group("Generated product", members.map((projectId) => ({ projectId, revision: 0 })))).id!;
    const id = (await sdk.sessions.createFolder(folder, "Generated group chat")).id!, session = () => fixture.service.controller.snapshot().sessions.find((value) => value.id === id)!;
    await writeFile(join(session().repositories![1]!.root.root, "generated-web.txt"), "Generated edit.\n");
    const run = async (text: string) => { const result = await executeSlash(sdk, id, text, "tui"); return "text" in result && result.text ? result.text : JSON.stringify(result); };
    const listed = await run("/pr");
    assert.match(listed, /^generated-api: unchanged on \S+$/m); assert.match(listed, /^generated-web: uncommitted on \S+ \(.*aren't committed yet\.\)$/m);
    assert.match(await run("/diff generated-web"), /Generated edit\./); assert.doesNotMatch(await run("/diff generated-api"), /Generated edit\./);
    await assert.rejects(() => run("/pr open Generated change"), /generated-web/);
    assert.match(await run("/orchestrator on"), /orchestrates its project group/); assert.equal(session().orchestrator?.projectFolderId, folder);
    await run("/orchestrator off"); assert.equal(session().orchestrator, undefined);
    const setup = await createTestRenderer({ width: 140, height: 55, kittyKeyboard: true, useMouse: true, exitOnCtrlC: false }), root = createRoot(setup.renderer);
    const shown = (text: string) => waitTuiFrame(setup, text);
    try {
      flushSync(() => root.render(createElement(TuiApp, { client: sdk, initialSessionId: id }))); await shown("Write a prompt");
      const tab = setup.renderer.root.findDescendantById("tui-tab-code-requests"); assert.ok(tab instanceof Renderable);
      await setup.mockMouse.click(tab.x + 5, tab.y); await shown("Review changes in generated-web"); await shown("List this chat's pull requests");
      setup.mockInput.pressArrow("down"); setup.mockInput.pressEnter(); await shown("+Generated edit.");
    } finally { flushSync(() => root.unmount()); await setup.dispose(); }
  } finally { sdk.disconnect(); await fixture.close(); }
});
