import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createNativeActions, type NativeHost } from "../apps/tui/src/native.ts";
import { waitFor } from "./fixture.ts";
import { ciTime } from "./fixtures/time-scale.ts";

/**
 * The real Linux helpers against a throwaway display. These replace the clipboard of the display they run on, so they
 * run only when MOGURI_TEST_LINUX_DESKTOP=1, which CI sets under xvfb-run; see docs/development.md.
 */
const desktop = process.platform === "linux" && process.env.MOGURI_TEST_LINUX_DESKTOP === "1";
const x11 = desktop && Boolean(process.env.DISPLAY), wayland = desktop && Boolean(process.env.WAYLAND_DISPLAY);
const run = promisify(execFile);
const text = "generated clipboard text; $(not run) `not run`\n-second line with ünïcödé ✓";
const which = async (command: string) => (await run("which", [command])).stdout.trim();
const readX11 = async () => (await run("xclip", ["-selection", "clipboard", "-o"])).stdout;

/** A PATH that holds only the named tools, as on a machine where the others are not installed. */
async function onlyTools(directory: string, ...tools: string[]) {
  const bin = join(directory, `bin-${tools.join("-") || "none"}`);
  await mkdir(bin);
  for (const tool of tools) await symlink(await which(tool), join(bin, tool));
  return bin;
}
async function defunctChildren(): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = await readFile(`/proc/${entry}/stat`, "utf8").catch(() => "");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields[0] === "Z" && Number(fields[1]) === process.pid) found.push(stat.slice(0, stat.lastIndexOf(")") + 1));
  }
  return found;
}
async function scratch(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "moguri-native-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const actions = (overrides: Partial<NativeHost> = {}) => createNativeActions({ env: { ...process.env, WAYLAND_DISPLAY: undefined }, ...overrides });

test("real xclip owns the clipboard once copy returns and leaves no defunct child", { skip: !x11 }, async () => {
  const started = Date.now();
  assert.equal(await actions().copy(text), undefined);
  assert.ok(Date.now() - started < ciTime(3000), "copy waited for the background selection owner");
  assert.equal(await readX11(), text);
  await actions().copy("");
  assert.equal(await readX11(), "");
  await waitFor(async () => (await defunctChildren()).length === 0 || null, 2000).catch(() => {});
  assert.deepEqual(await defunctChildren(), []);
});

test("real xsel copies when xclip is not installed", { skip: !x11 }, async (t) => {
  const bin = await onlyTools(await scratch(t), "xsel");
  await actions({ env: { ...process.env, WAYLAND_DISPLAY: undefined, PATH: bin } }).copy(`${text} through xsel`);
  assert.equal(await readX11(), `${text} through xsel`);
});

test("a process that copied exits on its own and the clipboard keeps the text", { skip: !x11 && !wayland, timeout: ciTime(60_000) }, async (t) => {
  const script = `import { createNativeActions } from ${JSON.stringify(resolve("apps/tui/src/native.ts"))}; await createNativeActions().copy(process.argv.at(-1));`;
  const modes = [
    { tool: "xclip", available: x11, env: { ...process.env, WAYLAND_DISPLAY: undefined }, read: readX11 },
    { tool: "wl-copy", available: wayland, env: process.env, read: async () => (await run("wl-paste", ["--no-newline"])).stdout },
  ];
  for (const mode of modes) if (mode.available) await t.test(mode.tool, async () => {
    const copied = `generated text that outlives its ${mode.tool} process`, started = Date.now();
    // No forced exit: a pipe still held by the selection owner must not keep this process alive.
    await run(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script, copied], { env: mode.env, timeout: ciTime(20_000) });
    assert.ok(Date.now() - started < ciTime(15_000));
    assert.equal(await mode.read(), copied);
  });
});

test("real clipboard tools report an unreachable display and a missing install", { skip: !desktop }, async (t) => {
  await assert.rejects(actions({ env: { ...process.env, WAYLAND_DISPLAY: undefined, DISPLAY: ":987" } }).copy(text), /^Error: xclip failed \(1\): .*display/i);
  const empty = await onlyTools(await scratch(t));
  await assert.rejects(actions({ env: { ...process.env, DISPLAY: ":987", PATH: empty } }).copy(text), /No clipboard tool was found\. Install wl-clipboard/);
  await assert.rejects(actions({ env: { ...process.env, PATH: empty } }).browser("https://example.test/"), /xdg-open was not found\. Install xdg-utils/);
});

test("real wl-copy owns the Wayland clipboard once copy returns", { skip: !wayland }, async () => {
  assert.equal(await createNativeActions().copy(text), undefined);
  assert.equal((await run("wl-paste", ["--no-newline"])).stdout, text);
  assert.match((await run("wl-paste", ["--list-types"])).stdout, /^text\/plain;charset=utf-8$/m);
  assert.deepEqual(await defunctChildren(), []);
});

/** A private XDG setup whose only handler for links and text files is the given script, so no installed browser or editor runs. */
async function onlyHandler(directory: string, script: string): Promise<NodeJS.ProcessEnv> {
  const handler = join(directory, "handler.sh"), data = join(directory, "data"), config = join(directory, "config");
  await writeFile(handler, `#!/bin/sh\n${script}\n`); await chmod(handler, 0o755);
  await mkdir(join(data, "applications"), { recursive: true }); await mkdir(config);
  await writeFile(join(data, "applications", "moguri-generated.desktop"),
    `[Desktop Entry]\nType=Application\nName=Generated handler\nExec=${handler} %u\nMimeType=text/plain;x-scheme-handler/https;\n`);
  await writeFile(join(config, "mimeapps.list"), "[Default Applications]\ntext/plain=moguri-generated.desktop\nx-scheme-handler/https=moguri-generated.desktop\n");
  return { ...process.env, BROWSER: undefined, XDG_CURRENT_DESKTOP: "", DE: "", XDG_DATA_HOME: data, XDG_DATA_DIRS: data, XDG_CONFIG_HOME: config, XDG_CONFIG_DIRS: config };
}

test("real xdg-open hands a link and a file to their handlers without a shell", { skip: !x11, timeout: ciTime(30_000) }, async (t) => {
  const directory = await scratch(t), record = join(directory, "opened.txt");
  const native = createNativeActions({ env: await onlyHandler(directory, `printf '%s\\n' "$1" >> ${JSON.stringify(record)}`) });
  const url = "https://example.test/generated?touch=$(touch%20owned)&next=;id";
  await native.browser(url);
  const file = join(directory, "generated notes.txt");
  await writeFile(file, "Generated notes.\n");
  await native.file(file);
  assert.deepEqual((await readFile(record, "utf8")).trim().split("\n"), [url, file]);
  await assert.rejects(native.file(join(directory, "missing.txt")), /xdg-open could not open .*missing\.txt: the file does not exist\./);
  assert.deepEqual(await defunctChildren(), []);
});

test("real xdg-open that stays with its browser does not hold up the caller or get stopped", { skip: !x11, timeout: ciTime(30_000) }, async (t) => {
  const directory = await scratch(t), marker = join(directory, "started");
  const children: ChildProcess[] = [];
  t.after(() => { for (const child of children) if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* It already ended. */ } });
  const native = createNativeActions({ env: await onlyHandler(directory, `touch ${JSON.stringify(marker)}\nexec sleep 600`), launchGraceMs: 500,
    spawn: (command, args, options) => { const child = spawn(command, args, options); children.push(child); return child; } });
  const started = Date.now();
  await native.browser("https://example.test/foreground");
  assert.ok(Date.now() - started < ciTime(5000));
  await waitFor(async () => (await readdir(directory)).includes("started"), 5000);
  const opener = children[0]!;
  assert.equal(opener.exitCode, null, "the foreground opener was stopped");
  // Its own session: closing the terminal cannot stop it, and a terminal browser cannot take over this TUI's terminal.
  const stat = await readFile(`/proc/${opener.pid}/stat`, "utf8"), fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  assert.equal(Number(fields[3]), opener.pid, "xdg-open does not lead its own session");
  assert.equal(Number(fields[4]), 0, "xdg-open kept a controlling terminal");
});
