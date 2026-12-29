import assert from "node:assert/strict";
import test from "node:test";
import type { ManualUpdate, UpdateStatus } from "@moguri-dev/sdk";
import { bundledUpdate, settledUpdate, updateNotice, updatePrompt, type PendingUpdate } from "../apps/tui/src/update-prompt.ts";

const manual = (values: Partial<ManualUpdate> = {}): ManualUpdate => ({ version: "9.9.9", method: "apt", command: "sudo apt install /tmp/generated/Moguri-9.9.9-linux-x64.deb",
  reason: "Moguri can't install a .deb package itself.", releaseNotesUrl: "https://github.com/moguri-dev/moguri/releases/tag/v9.9.9", ...values });
const ready = { status: "ready", release: { manifest: { version: "9.9.9" } } } as Parameters<typeof bundledUpdate>[0]["operation"];
const values = (update: PendingUpdate) => updatePrompt(update).options.map((option) => option.value);

test("an app that installs its own update offers to open it", () => {
  const update = bundledUpdate({ operation: ready })!;
  assert.deepEqual(update, { version: "9.9.9", bundled: true });
  assert.match(updateNotice(update), /Moguri 9\.9\.9 is downloaded\. Press F1 to restart Moguri/);
  assert.deepEqual(values(update), ["restart", "hour", "tomorrow", "close"]);
  assert.equal(updatePrompt(update).options[0]!.name, "Open Moguri to install and restart");
});

test("an app that cannot replace itself shows the command, even when its package is downloaded", () => {
  const update = bundledUpdate({ operation: ready, manual: manual() })!, prompt = updatePrompt(update);
  assert.equal(updateNotice(update), "Moguri 9.9.9 is available. Press F1 for the command that updates it, or snooze.");
  assert.equal(prompt.title, "Moguri 9.9.9 is available");
  assert.ok(prompt.detail.includes(manual().reason) && prompt.detail.includes(manual().command!));
  assert.deepEqual(values(update), ["copy", "notes", "hour", "tomorrow", "close"]);
  assert.ok(!prompt.options.some((option) => /restart/i.test(option.name)));
});

test("a command shows with nothing downloaded, and no command means only the release notes", () => {
  assert.deepEqual(values(bundledUpdate({ operation: null, manual: manual() })!), ["copy", "notes", "hour", "tomorrow", "close"]);
  const download = bundledUpdate({ operation: null, manual: manual({ method: "download", command: null }) })!;
  assert.deepEqual(values(download), ["notes", "hour", "tomorrow", "close"]);
  assert.equal(updateNotice(download), "Moguri 9.9.9 is available. Press F1 to see how to get it, or snooze.");
});

test("nothing is offered without a finished download or a command, and a standalone TUI restarts itself", () => {
  assert.equal(bundledUpdate({ operation: null }), null);
  assert.equal(bundledUpdate({ operation: { ...ready!, status: "downloading" } as typeof ready }), null);
  assert.equal(updatePrompt({ version: "9.9.9", bundled: false }).options[0]!.name, "Restart now");
  assert.match(updateNotice({ version: "9.9.9", bundled: false }), /^Moguri TUI 9\.9\.9 is downloaded\. Press F1 to restart and install it/);
});

test("a download that a running check replaces is never offered", async () => {
  const progress = { phase: "checking" }, newest = { status: "ready", release: { manifest: { version: "10.0.0" } } };
  const answers = [{ operation: ready, progress }, { operation: { ...newest, status: "downloading" }, progress }, { operation: newest }] as unknown as UpdateStatus[];
  assert.equal(bundledUpdate(await settledUpdate(async () => answers.shift()!, () => true, 1))?.version, "10.0.0"); assert.equal(answers.length, 0);
  const closed = { operation: ready, progress } as unknown as UpdateStatus;
  assert.equal(await settledUpdate(async () => closed, () => false, 1), closed);
});
