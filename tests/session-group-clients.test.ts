import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { MoguriSdk, executeSlash, type SessionGroupOverview } from "@moguri-dev/sdk";
import { setupFixture, waitFor } from "./fixture.ts";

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
