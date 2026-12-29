import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { SpawnOptions } from "node:child_process";
import { createNativeActions, OSC52_MAX_BYTES, type NativeChild, type NativeHost } from "../apps/tui/src/native.ts";

type Script =
  | { exit: number; stderr?: string; holdStderr?: boolean; brokenStdin?: boolean }
  | { missing: true }
  | { hang: true };

class FakeChild extends EventEmitter implements NativeChild {
  readonly stdin: Writable | null;
  readonly stderr: (PassThrough & { unref: () => void }) | null;
  input = "";
  kills: string[] = [];
  unrefs = 0;
  stderrUnrefs = 0;
  constructor(readonly command: string, readonly args: string[], readonly options: SpawnOptions) {
    super();
    const stdio = Array.isArray(options.stdio) ? options.stdio : [options.stdio, options.stdio, options.stdio];
    this.stdin = stdio[0] === "pipe" ? new Writable({ write: (chunk: Buffer, _encoding, done) => { this.input += chunk.toString("utf8"); done(); } }) : null;
    this.stderr = stdio[2] === "pipe" ? Object.assign(new PassThrough(), { unref: () => { this.stderrUnrefs++; } }) : null;
  }
  kill(signal?: NodeJS.Signals) { this.kills.push(signal ?? "SIGTERM"); return true; }
  unref() { this.unrefs++; }
}

/** A generated host: every spawn is recorded and plays one scripted helper, never a real process. */
function fakeHost(overrides: Partial<NativeHost>, scripts: Record<string, Script>) {
  const children: FakeChild[] = [];
  // Only a helper that never answers is waited out; one that answers must not lose to the timer on a stalled machine.
  const waitMs = Object.values(scripts).some((script) => "hang" in script) ? 40 : 10_000;
  const host: Partial<NativeHost> = {
    clipboardTimeoutMs: waitMs, launchGraceMs: waitMs, ...overrides,
    spawn: (command, args, options) => {
      const child = new FakeChild(command, args, options), script = scripts[command];
      children.push(child);
      if (!script) throw new Error(`The generated host has no script for ${command}.`);
      setImmediate(() => {
        if ("missing" in script) { child.emit("error", Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" })); return; }
        if ("hang" in script) return;
        if (script.brokenStdin) child.stdin?.destroy(new Error("write EPIPE"));
        if (script.stderr) child.stderr?.write(script.stderr);
        if (!script.holdStderr) child.stderr?.end();
        child.emit("exit", script.exit, null);
      });
      return child;
    },
  };
  return { actions: createNativeActions(host), children, calls: () => children.map((child) => [child.command, ...child.args]) };
}
const linux = (env: NodeJS.ProcessEnv, scripts: Record<string, Script>, overrides: Partial<NativeHost> = {}) => fakeHost({ platform: "linux", env, ...overrides }, scripts);

test("macOS keeps opening with open and copying with pbcopy", async () => {
  const { actions, children, calls } = fakeHost({ platform: "darwin", env: {} }, { open: { exit: 0 }, pbcopy: { exit: 0 } });
  await actions.browser("https://example.test/generated path");
  await actions.file("/generated/report.md");
  assert.equal(await actions.copy("generated text"), undefined);
  await actions.openApp?.();
  assert.deepEqual(calls(), [["open", "https://example.test/generated%20path"], ["open", "/generated/report.md"], ["pbcopy"], ["open", "-b", "dev.moguri.app"]]);
  assert.equal(children[2]!.input, "generated text");
  for (const child of children) assert.deepEqual(child.options, { stdio: ["pipe", "ignore", "pipe"] });
});

test("macOS reports a failed helper with its own message", async () => {
  const { actions } = fakeHost({ platform: "darwin", env: {} }, { open: { exit: 1, stderr: "The file /generated/missing does not exist.\n" } });
  await assert.rejects(actions.file("/generated/missing"), { message: "open failed (1): The file /generated/missing does not exist." });
});

test("only HTTP(S) links reach a browser on every platform", async () => {
  for (const platform of ["darwin", "linux"] as const) {
    const { actions, children } = fakeHost({ platform, env: { DISPLAY: ":0" } }, {});
    await assert.rejects(actions.browser("file:///etc/passwd"), /Only HTTP\(S\) browser URLs are supported/);
    await assert.rejects(actions.browser("javascript:alert(1)"), /Only HTTP\(S\) browser URLs are supported/);
    assert.equal(children.length, 0);
  }
});

test("Linux opens links and files with xdg-open in its own session, away from the terminal", async () => {
  const { actions, children, calls } = linux({ DISPLAY: ":0" }, { "xdg-open": { exit: 0 } });
  await actions.browser("https://example.test/a?b=$(generated)&c=;d");
  await actions.file("/generated/report.md");
  await actions.file("-generated.md");
  assert.deepEqual(calls(), [["xdg-open", "https://example.test/a?b=$(generated)&c=;d"], ["xdg-open", "/generated/report.md"], ["xdg-open", "./-generated.md"]]);
  for (const child of children) {
    assert.equal(child.options.stdio, "ignore");
    assert.equal(child.options.detached, true);
    assert.equal(child.options.shell, undefined);
  }
});

test("Linux treats an xdg-open that stays in the foreground as launched and stops waiting", async () => {
  const { actions, children } = linux({ DISPLAY: ":0" }, { "xdg-open": { hang: true } });
  await actions.browser("https://example.test/");
  assert.equal(children[0]!.unrefs, 1);
  assert.deepEqual(children[0]!.kills, []);
});

test("Linux names xdg-utils when xdg-open is not installed", async () => {
  const { actions } = linux({ DISPLAY: ":0" }, { "xdg-open": { missing: true } });
  await assert.rejects(actions.browser("https://example.test/"), /xdg-open was not found\. Install xdg-utils/);
  await assert.rejects(actions.file("/generated/report.md"), /xdg-open was not found\. Install xdg-utils/);
});

test("Linux explains why xdg-open failed, including a session without a display", async () => {
  const missing = linux({ WAYLAND_DISPLAY: "wayland-0" }, { "xdg-open": { exit: 2 } });
  await assert.rejects(missing.actions.file("/generated/missing.md"), { message: "xdg-open could not open /generated/missing.md: the file does not exist." });
  const headless = linux({}, { "xdg-open": { exit: 3 } });
  await assert.rejects(headless.actions.browser("https://example.test/"),
    { message: "xdg-open could not open https://example.test/: no application is available to open it. This session has no graphical display (WAYLAND_DISPLAY and DISPLAY are unset)." });
  const failed = linux({ DISPLAY: ":0" }, { "xdg-open": { exit: 4 } });
  await assert.rejects(failed.actions.browser("https://example.test/"), { message: "xdg-open could not open https://example.test/: the application that should open it failed." });
});

test("Linux copies with wl-copy under Wayland and passes the text only through stdin", async () => {
  const text = "generated; $(text) `with` 'shell' \"characters\"\n-and --flags";
  const { actions, children, calls } = linux({ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }, { "wl-copy": { exit: 0, holdStderr: true } });
  assert.equal(await actions.copy(text), undefined);
  assert.deepEqual(calls(), [["wl-copy", "--type", "text/plain"]]);
  const child = children[0]!;
  assert.equal(child.input, text);
  assert.deepEqual(child.options.stdio, ["pipe", "ignore", "pipe"]);
  assert.equal(child.options.detached, true);
  assert.equal(child.options.shell, undefined);
  // The helper's background copy keeps stderr open; it must not keep the TUI alive or be cut off.
  assert.equal(child.stderrUnrefs, 1);
  assert.equal(child.stderr!.destroyed, false);
  assert.deepEqual(child.kills, []);
});

test("Linux copies with xclip on X11, then xsel when xclip is not installed", async () => {
  const first = linux({ DISPLAY: ":0" }, { xclip: { exit: 0, holdStderr: true } });
  await first.actions.copy("generated text");
  assert.deepEqual(first.calls(), [["xclip", "-selection", "clipboard"]]);
  assert.equal(first.children[0]!.input, "generated text");
  const second = linux({ DISPLAY: ":0" }, { xclip: { missing: true }, xsel: { exit: 0 } });
  await second.actions.copy("generated text");
  assert.deepEqual(second.calls(), [["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]]);
  assert.equal(second.children[1]!.input, "generated text");
});

test("Linux falls back from a missing wl-copy to the X11 tools only when XWayland is there", async () => {
  const xwayland = linux({ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }, { "wl-copy": { missing: true }, xclip: { exit: 0 } });
  await xwayland.actions.copy("generated text");
  assert.deepEqual(xwayland.calls(), [["wl-copy", "--type", "text/plain"], ["xclip", "-selection", "clipboard"]]);
  const wayland = linux({ WAYLAND_DISPLAY: "wayland-0" }, { "wl-copy": { missing: true } });
  await assert.rejects(wayland.actions.copy("generated text"), /No clipboard tool was found\. Install wl-clipboard \(Wayland\), or xclip or xsel \(X11\)/);
  assert.deepEqual(wayland.calls(), [["wl-copy", "--type", "text/plain"]]);
});

test("Linux names the tools to install when no clipboard tool is present", async () => {
  const { actions, calls } = linux({ DISPLAY: ":0" }, { xclip: { missing: true }, xsel: { missing: true } });
  await assert.rejects(actions.copy("generated text"), { message: "No clipboard tool was found. Install wl-clipboard (Wayland), or xclip or xsel (X11), with your package manager, then copy again." });
  assert.equal(calls().length, 2);
});

test("Linux reports an installed clipboard tool's own failure instead of trying another", async () => {
  const { actions, calls } = linux({ DISPLAY: ":9" }, { xclip: { exit: 1, stderr: "Error: Can't open display: :9\n", brokenStdin: true }, xsel: { exit: 0 } });
  await assert.rejects(actions.copy("generated text"), { message: "xclip failed (1): Error: Can't open display: :9" });
  assert.deepEqual(calls(), [["xclip", "-selection", "clipboard"]]);
});

test("Linux stops a clipboard tool that never finishes and says the copy is unconfirmed", async () => {
  const { actions, children } = linux({ WAYLAND_DISPLAY: "wayland-0" }, { "wl-copy": { hang: true } });
  await assert.rejects(actions.copy("generated text"), /wl-copy did not finish within 0\.04 s, so the copy is not confirmed\. It was stopped\./);
  assert.deepEqual(children[0]!.kills, ["SIGKILL"]);
});

test("Linux without a display copies through the terminal and says so", async () => {
  const sent: string[] = [];
  const { actions, children } = linux({}, {}, { terminalClipboard: (text) => { sent.push(text); return true; } });
  const notice = await actions.copy("generated text");
  assert.deepEqual(sent, ["generated text"]);
  assert.match(notice ?? "", /terminal's clipboard \(OSC 52\)/);
  assert.equal(children.length, 0);
});

test("Linux without a display never uses the terminal clipboard when a display tool can run", async () => {
  const sent: string[] = [];
  const { actions } = linux({ DISPLAY: ":0" }, { xclip: { missing: true }, xsel: { missing: true } }, { terminalClipboard: (text) => { sent.push(text); return true; } });
  await assert.rejects(actions.copy("generated text"), /No clipboard tool was found/);
  assert.deepEqual(sent, []);
});

test("Linux without a display fails clearly when the terminal cannot take the copy", async () => {
  const refused = linux({}, {}, { terminalClipboard: () => false });
  await assert.rejects(refused.actions.copy("generated text"),
    /no graphical display \(WAYLAND_DISPLAY and DISPLAY are unset\) and this terminal does not accept clipboard copies \(OSC 52\)\. .*wl-clipboard, xclip or xsel/);
  const piped = linux({}, {});
  await assert.rejects(piped.actions.copy("generated text"), /no graphical display \(WAYLAND_DISPLAY and DISPLAY are unset\) and no terminal to copy through\. .*wl-clipboard, xclip or xsel/);
  const sent: string[] = [];
  const large = linux({}, {}, { terminalClipboard: (text) => { sent.push(text); return true; } });
  await assert.rejects(large.actions.copy("é".repeat(OSC52_MAX_BYTES / 2 + 1)), new RegExp(`larger than the ${OSC52_MAX_BYTES} bytes a terminal clipboard copy can carry`));
  assert.deepEqual(sent, []);
  assert.match(await large.actions.copy("é".repeat(OSC52_MAX_BYTES / 2)) ?? "", /OSC 52/);
});

test("Linux opens the installed desktop app in its own session and leaves it running", async () => {
  const running = linux({ DISPLAY: ":0" }, { "moguri-desktop": { hang: true } });
  await running.actions.openApp!();
  assert.deepEqual(running.calls(), [["moguri-desktop"]]);
  assert.equal(running.children[0]!.options.stdio, "ignore");
  assert.equal(running.children[0]!.options.detached, true);
  assert.equal(running.children[0]!.unrefs, 1);
  assert.deepEqual(running.children[0]!.kills, []);
  // A second launch shows the window of the app that already runs, then exits.
  const shown = linux({ WAYLAND_DISPLAY: "wayland-0" }, { "moguri-desktop": { exit: 0 } });
  await shown.actions.openApp!();
  assert.deepEqual(shown.calls(), [["moguri-desktop"]]);
});

test("Linux opens the AppImage this terminal UI runs from, never another program's AppImage", async () => {
  const image = "/home/generated/Moguri.AppImage", env = { DISPLAY: ":0", APPIMAGE: image, APPDIR: "/tmp/.mount_Moguri1" };
  const inside = linux(env, { [image]: { hang: true } }, { location: "/tmp/.mount_Moguri1/opt/Moguri/resources/app/node_modules/@moguri-dev/tui/dist/tui.mjs" });
  await inside.actions.openApp!();
  assert.deepEqual(inside.calls(), [[image]]);
  const terminal = linux(env, { "moguri-desktop": { exit: 0 } }, { location: "/usr/lib/node_modules/@moguri-dev/tui/dist/tui.mjs" });
  await terminal.actions.openApp!();
  assert.deepEqual(terminal.calls(), [["moguri-desktop"]]);
});

test("Linux says how to get the desktop app when it is not installed, and why it did not open", async () => {
  const missing = linux({ DISPLAY: ":0" }, { "moguri-desktop": { missing: true } });
  await assert.rejects(missing.actions.openApp!(), { message: "The Moguri desktop app is not installed: moguri-desktop was not found. Install the .deb from https://github.com/moguri-dev/moguri/releases, or open your Moguri AppImage yourself." });
  const headless = linux({}, { "moguri-desktop": { exit: 1 } });
  await assert.rejects(headless.actions.openApp!(),
    { message: "The Moguri desktop app did not open: moguri-desktop exited with status 1. This session has no graphical display (WAYLAND_DISPLAY and DISPLAY are unset)." });
  const failed = linux({ DISPLAY: ":0" }, { "moguri-desktop": { exit: 1 } });
  await assert.rejects(failed.actions.openApp!(), { message: "The Moguri desktop app did not open: moguri-desktop exited with status 1. Run it in a terminal to see why." });
});

const SYSTEM32 = "C:\\Windows\\System32", EXPLORER = "C:\\Windows\\explorer.exe", RUNDLL = `${SYSTEM32}\\rundll32.exe`, POWERSHELL = `${SYSTEM32}\\WindowsPowerShell\\v1.0\\powershell.exe`;
const windows = (scripts: Record<string, Script>, overrides: Partial<NativeHost> = {}) =>
  fakeHost({ platform: "win32", env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\generated\\AppData\\Local" }, exists: async () => true, ...overrides }, scripts);

test("Windows opens links with its own handler, without a shell", async () => {
  const { actions, children, calls } = windows({ [RUNDLL]: { exit: 0 } });
  await actions.browser("https://example.test/a b?c=$(generated)&d=;%PATH%");
  assert.deepEqual(calls(), [[RUNDLL, "url.dll,FileProtocolHandler", "https://example.test/a%20b?c=$(generated)&d=;%PATH%"]]);
  assert.equal(children[0]!.options.shell, undefined);
  await assert.rejects(windows({ [RUNDLL]: { exit: 1 } }).actions.browser("https://example.test/"), /Windows could not open https:\/\/example\.test\/: rundll32\.exe exited with status 1/);
});

test("Windows opens documents and only shows files it would run", async () => {
  const { actions, children, calls } = windows({ [EXPLORER]: { exit: 1 } });
  await actions.file("C:\\generated folder\\a, b.md");
  assert.deepEqual(calls().at(-1), [EXPLORER, '"C:\\generated folder\\a, b.md"']);
  assert.equal(children[0]!.options.windowsVerbatimArguments, true);
  for (const name of ["run.js", "run.JS", "run.cmd", "run.vbs", "setup.msi", "page.hta", "link.lnk", "no-extension", "a.md.exe", "a.md ", "a.txt:run.js"]) {
    await actions.file(`C:\\generated\\${name}`);
    assert.deepEqual(calls().at(-1), [EXPLORER, `/select,"C:\\generated\\${name}"`], name);
  }
  const missing = windows({}, { exists: async () => false });
  await assert.rejects(missing.actions.file("C:\\generated\\missing.md"), { message: "C:\\generated\\missing.md could not be opened: the file does not exist." });
  assert.equal(missing.children.length, 0);
});

test("Windows copies the exact text through standard input and reports what went wrong", async () => {
  const text = "generated %PATH% $(text) 'quotes' \"more\"\r\n-ünïcödé ✓", { actions, children, calls } = windows({ [POWERSHELL]: { exit: 0 } });
  assert.equal(await actions.copy(text), undefined);
  assert.equal(children[0]!.input, text);
  assert.ok(!calls()[0]!.join(" ").includes("generated"));
  assert.equal(children[0]!.options.windowsHide, true);
  await assert.rejects(windows({ [POWERSHELL]: { exit: 1, stderr: "Requested Clipboard operation did not succeed.\r\n" } }).actions.copy(text),
    { message: "Windows did not copy the text (1): Requested Clipboard operation did not succeed." });
  const slow = windows({ [POWERSHELL]: { hang: true } });
  await assert.rejects(slow.actions.copy(text), /did not finish copying within 0\.04 s, so the copy is not confirmed/);
  assert.deepEqual(slow.children[0]!.kills, ["SIGKILL"]);
});

test("Windows opens the installed desktop app and says where to get it when it is missing", async () => {
  const app = "C:\\Users\\generated\\AppData\\Local\\Programs\\Moguri\\Moguri.exe", running = windows({ [app]: { hang: true } });
  await running.actions.openApp!();
  assert.deepEqual(running.calls(), [[app]]); assert.equal(running.children[0]!.unrefs, 1); assert.equal(running.children[0]!.options.detached, true);
  await assert.rejects(windows({}, { exists: async () => false }).actions.openApp!(), /is not installed: .*Moguri\.exe was not found\. Install it from https:\/\/github\.com\/moguri-dev\/moguri\/releases/);
  await assert.rejects(windows({ [app]: { exit: 3 } }).actions.openApp!(), /did not open: .*Moguri\.exe exited with status 3/);
});

test("other platforms refuse every native action without running a helper", async () => {
  const { actions, children } = fakeHost({ platform: "freebsd", env: {} }, {});
  for (const action of [actions.browser("https://example.test/"), actions.file("/generated.md"), actions.copy("generated text"), actions.openApp!()])
    await assert.rejects(action, /is not supported on freebsd yet\. The Moguri terminal UI supports macOS, Linux and Windows\./);
  assert.equal(children.length, 0);
  assert.equal(typeof actions.saveExport, "function");
});
