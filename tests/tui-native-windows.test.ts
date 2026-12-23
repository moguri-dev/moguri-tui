import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { createNativeActions } from "../apps/tui/src/native.ts";
import { ciTime } from "./fixtures/time-scale.ts";

/** The real Windows helpers. These replace the clipboard and open windows, so they run only when MOGURI_TEST_WINDOWS_DESKTOP=1, as in CI. */
const desktop = { skip: !(process.platform === "win32" && process.env.MOGURI_TEST_WINDOWS_DESKTOP === "1") && "Set MOGURI_TEST_WINDOWS_DESKTOP=1 on a Windows computer whose clipboard and windows may change." };
const powershell = async (command: string) => (await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true })).stdout;
const until = async <T>(read: () => Promise<T | null>, what: string): Promise<T> => {
  for (const deadline = Date.now() + ciTime(15_000); Date.now() < deadline;) { const value = await read(); if (value !== null) return value; await sleep(500); }
  throw new Error(`${what} did not happen in time.`);
};

test("the real clipboard receives exactly the copied text", desktop, async () => {
  const read = async () => Buffer.from(await powershell("[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string](Get-Clipboard -Raw)))"), "base64").toString("utf8");
  for (const text of ["generated clipboard text; $(not run) %PATH% `not run`\r\n-second line with ünïcödé ✓ 🙂", "generated\nlines", ""]) {
    await createNativeActions().copy(text);
    assert.equal(await read(), text);
  }
});

test("a real browser requests exactly the opened link", desktop, async (t) => {
  let requested: string | null = null;
  const server = createServer((request, response) => { if (request.url?.startsWith("/generated")) requested = request.url; response.end("Generated page."); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  await createNativeActions().browser(`http://127.0.0.1:${address.port}/generated?a=b&c=d,e`);
  assert.equal(await until(async () => requested, "The request of the default browser"), "/generated?a=b&c=d,e");
});

test("a real document opens in its viewer, and a script is shown but never run", desktop, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "moguri generated, native-")), marker = join(directory, "ran.txt"), document = join(directory, "generated, document.txt");
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 10 }));
  await writeFile(document, "Generated document.\n");
  await createNativeActions().file(document);
  const viewer = await until(async () => (await powershell(`(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*generated, document.txt*' -and $_.Name -notin 'explorer.exe','powershell.exe' }).ProcessId`)).trim() || null, "The viewer");
  for (const pid of viewer.split(/\s+/)) process.kill(Number(pid));
  const script = join(directory, "generated-script.js");
  await writeFile(script, `new ActiveXObject("Scripting.FileSystemObject").CreateTextFile(${JSON.stringify(marker)});\n`);
  await createNativeActions().file(script);
  await sleep(ciTime(2000));
  await assert.rejects(access(marker), { code: "ENOENT" });
});
