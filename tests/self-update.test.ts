import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyCommand, applyUpdate, checkForUpdate, installKind, manualUpdate, newerStable, pendingUpdate, readUpdateState, snoozeUpdate, snoozed, tomorrowMorning } from "../apps/cli/src/self-update.ts";
import { TUI_BUILD, bundledAppRoot, commandBuild, desktopBuild, tuiAbout } from "../apps/cli/src/build-info.ts";

const archive = Buffer.from("generated moguri tui update tarball");
const digest = createHash("sha512").update(archive).digest("hex");
const release = (tag: string, changes: Record<string, unknown> = {}) => ({ tag_name: tag, draft: false, prerelease: false, assets: [
  { name: `moguri-dev-tui-${tag.slice(1)}.tgz`, size: archive.length, browser_download_url: `https://generated.example/${tag}.tgz` },
  { name: "SHA512SUMS", size: 200, browser_download_url: `https://generated.example/${tag}.sums` }], ...changes });
function fakeFetch(releases: unknown[], body = archive, requests: string[] = []): typeof fetch {
  return (async (input: string | URL) => {
    const url = String(input); requests.push(url);
    if (url.includes("api.github.com")) return new Response(JSON.stringify(releases), { status: 200 });
    if (url.endsWith(".sums")) return new Response(`${digest}  moguri-dev-tui-${url.match(/v([\d.]+)\.sums$/)![1]}.tgz\n`, { status: 200 });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
}
const withCache = async (run: (cacheDir: string) => Promise<void>) => {
  const cacheDir = await mkdtemp(join(tmpdir(), "moguri-generated-tui-update-"));
  try { await run(cacheDir); } finally { await rm(cacheDir, { recursive: true, force: true }); }
};

test("install kind follows where the package lives, and only newer stable releases are offered", () => {
  assert.equal(installKind("/Applications/Moguri.app/Contents/Resources/app/node_modules/@moguri-dev/tui/dist/cli.mjs", "0.32.1"), "bundled");
  assert.equal(installKind("/opt/Moguri/resources/app/node_modules/@moguri-dev/tui/dist/cli.mjs", "0.32.1"), "bundled");
  assert.equal(installKind("/tmp/.mount_Moguri1/opt/Moguri/resources/app/node_modules/@moguri-dev/tui/dist/tui.mjs", "0.32.1"), "bundled");
  assert.equal(installKind("C:\\Users\\generated\\AppData\\Local\\Programs\\Moguri\\resources\\app\\node_modules\\@moguri-dev\\tui\\dist\\cli.mjs", "0.32.1"), "bundled");
  assert.equal(installKind("C:\\Users\\generated\\AppData\\Roaming\\npm\\node_modules\\@moguri-dev\\tui\\dist\\cli.mjs", "0.32.1"), "npm");
  assert.equal(installKind("/opt/homebrew/Cellar/moguri-tui/0.32.1/libexec/lib/node_modules/@moguri-dev/tui/dist/cli.mjs", "0.32.1"), "homebrew");
  assert.equal(installKind("/usr/local/lib/node_modules/@moguri-dev/tui/dist/cli.mjs", "0.32.1"), "npm");
  assert.equal(installKind("/work/moguri-tui/apps/cli/src/self-update.ts", "source"), "source");
  assert.equal(newerStable("v0.32.2", "0.32.1"), true); assert.equal(newerStable("v0.32.1", "0.32.1"), false);
  assert.equal(newerStable("v0.32.0", "0.32.0-alpha.13"), true); assert.equal(newerStable("v0.33.0-rc.1", "0.32.1"), false);
  assert.equal(TUI_BUILD.version, "source");
  assert.equal(bundledAppRoot("/Applications/Moguri.app/Contents/Resources/app/node_modules/@moguri-dev/tui/dist/cli.mjs"), "/Applications/Moguri.app/Contents/Resources/app");
  assert.equal(bundledAppRoot("/opt/Moguri/resources/app/node_modules/@moguri-dev/tui/dist/cli.mjs"), "/opt/Moguri/resources/app");
  assert.equal(bundledAppRoot("C:\\Users\\generated\\AppData\\Local\\Programs\\Moguri\\resources\\app\\node_modules\\@moguri-dev\\tui\\dist\\cli.mjs"), "C:\\Users\\generated\\AppData\\Local\\Programs\\Moguri\\resources\\app");
  assert.equal(bundledAppRoot("/usr/local/lib/node_modules/@moguri-dev/tui/dist/cli.mjs"), null);
  assert.equal(desktopBuild(null), null);
  assert.match(tuiAbout(), /^Moguri\n  @moguri-dev\/tui\s+source\s+commit unknown\n  @moguri-dev\/sdk .*\n  Protocol \d+$/);
});

test("the moguri command reports the app's version when the app bundles it, and its own when standalone", () => withCache(async (root) => {
  assert.equal(commandBuild(null), TUI_BUILD);
  const commit = "a".repeat(40);
  await mkdir(join(root, "dist"));
  await writeFile(join(root, "dist", "build-info.json"), JSON.stringify({ version: "0.40.0", commit }));
  assert.deepEqual(commandBuild(root), { name: "Moguri desktop", version: "0.40.0", commit });
  assert.match(tuiAbout(root), /^Moguri\n  Moguri desktop\s+0\.40\.0\s+a{40}\n  @moguri-dev\/tui\s+source\s+commit unknown\n  @moguri-dev\/sdk .*\n  Protocol \d+$/);
  await rm(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "0.39.0" }));
  assert.equal(commandBuild(root).version, "0.39.0", "an app without a build stamp still reports its package version");
  await rm(join(root, "package.json"));
  assert.equal(commandBuild(root), TUI_BUILD, "an unreadable app falls back to this package");
}));

test("a standalone npm install downloads the newest stable tarball once, verifies it and waits for a restart", () => withCache(async (cacheDir) => {
  const requests: string[] = [], options = { kind: "npm" as const, currentVersion: "0.32.1", cacheDir, now: () => Date.parse("2030-01-01T10:00:00Z") };
  const state = await checkForUpdate({ ...options, fetch: fakeFetch([release("v0.32.3"), release("v0.32.2"), release("v0.33.0", { prerelease: true }), release("v0.34.0", { draft: true })], archive, requests) });
  assert.equal(state.ready?.version, "0.32.3"); assert.equal(state.ready?.sha512, digest);
  assert.deepEqual(await readFile(state.ready!.archive!), archive);
  assert.equal(pendingUpdate(state, Date.now(), "0.32.1")?.version, "0.32.3");
  assert.equal(pendingUpdate(state, Date.now(), "0.32.3"), null, "an installed version is never offered again");
  const again = await checkForUpdate({ ...options, fetch: fakeFetch([], archive, requests) });
  assert.equal(again.ready?.version, "0.32.3"); assert.equal(requests.length, 3, "a check within four hours makes no request");
  const snoozedState = await snoozeUpdate(new Date("2030-01-01T11:00:00Z"), undefined, cacheDir);
  assert.equal(snoozed(snoozedState, "0.32.3", Date.parse("2030-01-01T10:30:00Z")), true);
  assert.equal(pendingUpdate(snoozedState, Date.parse("2030-01-01T10:30:00Z"), "0.32.1"), null);
  assert.equal(pendingUpdate(snoozedState, Date.parse("2030-01-01T11:00:00Z"), "0.32.1")?.version, "0.32.3");
  const ran: string[][] = [];
  assert.equal(await applyUpdate({ kind: "npm", platform: "linux", cacheDir, run: async (command, args) => { ran.push([command, ...args]); return ""; } }), "0.32.3");
  assert.deepEqual(ran, [["npm", "install", "--global", "--no-fund", "--no-audit", state.ready!.archive!]]);
  assert.equal((await readUpdateState(cacheDir)).ready, null);
}));

test("a tampered or mismatched download is discarded and never installed", () => withCache(async (cacheDir) => {
  const options = { kind: "npm" as const, currentVersion: "0.32.1", cacheDir, now: () => Date.now() };
  const bad = await checkForUpdate({ ...options, fetch: fakeFetch([release("v0.32.2")], Buffer.from("generated tampered bytes")) }, true);
  assert.equal(bad.ready, null); assert.match(bad.diagnostic ?? "", /does not match its published SHA-512/);
  const good = await checkForUpdate({ ...options, fetch: fakeFetch([release("v0.32.2")]) }, true);
  await writeFile(good.ready!.archive!, "generated changed on disk");
  await assert.rejects(() => applyUpdate({ kind: "npm", platform: "linux", cacheDir, run: async () => { throw new Error("must not run"); } }), /changed on disk/);
}));

test("on Windows a standalone install shows the command, because npm cannot replace files in use", () => withCache(async (cacheDir) => {
  const { ready } = await checkForUpdate({ kind: "npm", currentVersion: "0.32.1", cacheDir, fetch: fakeFetch([release("v0.32.2")]) }, true);
  const manual = manualUpdate(ready!, "npm", "win32")!;
  assert.equal(manual.command, `npm install --global --no-fund --no-audit "${ready!.archive}"`);
  assert.match(manual.reason, /moguri service stop/); assert.match(manual.releaseNotesUrl, /\/tag\/v0\.32\.2$/);
  await assert.rejects(() => applyUpdate({ kind: "npm", platform: "win32", cacheDir, run: async () => { throw new Error("must not run"); } }), /can't replace Moguri while it runs.*npm install --global/);
  assert.equal((await readUpdateState(cacheDir)).ready?.version, "0.32.2", "the download stays for the command");
  assert.equal(manualUpdate(ready!, "npm", "linux"), null); assert.equal(manualUpdate(ready!, "bundled", "win32"), null);
}));

test("Homebrew installs prefetch the formula and upgrade through brew; bundled ones defer to the app", () => withCache(async (cacheDir) => {
  const ran: string[][] = [];
  const state = await checkForUpdate({ kind: "homebrew", currentVersion: "0.32.1", cacheDir, fetch: fakeFetch([release("v0.32.2")]), run: async (command, args) => { ran.push([command, ...args]); return ""; } });
  assert.deepEqual(ran, [["brew", "fetch", "--formula", "moguri-tui"]]); assert.equal(state.ready?.archive, null);
  assert.deepEqual(applyCommand("homebrew", state.ready!), ["brew", ["upgrade", "moguri-tui"]]);
  assert.throws(() => applyCommand("bundled", state.ready!), /updates with the Moguri app/);
  const requests: string[] = [];
  await checkForUpdate({ kind: "bundled", currentVersion: "0.32.1", cacheDir, fetch: fakeFetch([], archive, requests) }, true);
  assert.equal(requests.length, 0, "a bundled TUI never downloads its own update");
  const morning = tomorrowMorning(new Date(2030, 11, 31, 23, 0));
  assert.deepEqual([morning.getFullYear(), morning.getMonth(), morning.getDate(), morning.getHours()], [2031, 0, 1, 9]);
}));
