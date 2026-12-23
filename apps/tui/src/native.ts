import { spawn, type SpawnOptions } from "node:child_process";
import { access } from "node:fs/promises";
import { sep, win32 } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { TuiNativeActions } from "./App.tsx";
import { saveArtifactExport } from "@moguri-dev/sdk/node";

/** The part of a spawned helper these bindings use. */
export interface NativeChild {
  readonly stdin: Writable | null;
  readonly stderr: (Readable & { unref?: () => unknown }) | null;
  once(event: "error", listener: (error: Error) => void): this;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  kill(signal?: NodeJS.Signals): boolean;
  unref(): void;
}
export interface NativeHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Where this program's own file is, which tells whether it runs from the Moguri AppImage. */
  location: string;
  spawn: (command: string, args: string[], options: SpawnOptions) => NativeChild;
  /** Copies through the terminal itself (OSC 52) and returns false when the terminal refuses. Absent when output is not a terminal. */
  terminalClipboard?: (text: string) => boolean;
  /** Whether a file is there. Windows tools report a missing one in a window of their own, or not at all. */
  exists: (path: string) => Promise<boolean>;
  /** How long a Linux or Windows clipboard tool may take to hand the text over. */
  clipboardTimeoutMs: number;
  /** How long xdg-open or the desktop app is watched for an early failure before it counts as launched. */
  launchGraceMs: number;
}
type PlatformActions = Required<Pick<TuiNativeActions, "browser" | "file" | "copy" | "openApp">>;

/** Base64 of this many bytes stays under the 100,000 byte sequence limit that terminals commonly apply to OSC 52. */
export const OSC52_MAX_BYTES = 74_994;

const stderrTail = (child: NativeChild) => {
  let text = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { text = (text + chunk).slice(-4096); });
  return () => text.trim();
};

async function invoke(host: NativeHost, command: string, args: string[], input?: string): Promise<void> {
  const child = host.spawn(command, args, { stdio: ["pipe", "ignore", "pipe"] });
  const error = stderrTail(child);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.stdin!.once("error", reject);
    child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} failed (${signal ?? code}): ${error() || "the operating system did not acknowledge the action"}`)));
    child.stdin!.end(input);
  });
}
const darwin = (host: NativeHost): PlatformActions => ({
  browser: (href) => invoke(host, "open", [href]),
  file: (path) => invoke(host, "open", [path]),
  copy: (text) => invoke(host, "pbcopy", [], text),
  /** Brings up the Moguri app, which shows its own restart prompt for a downloaded update. */
  openApp: () => invoke(host, "open", ["-b", "dev.moguri.app"]),
});

type Outcome =
  | { status: "missing" }
  | { status: "running"; child: NativeChild }
  | { status: "exited"; code: number | null; signal: NodeJS.Signals | null; stderr: string };

/**
 * Runs a desktop helper in its own session, so it cannot read this terminal and its background copy outlives it.
 * xdg-open can stay in the foreground with the application it starts, and wl-copy, xclip and xsel leave a background
 * process that owns the selection and inherits stderr. So this waits for the helper's own exit, never for its pipes,
 * and for at most waitMs.
 */
function detached(host: NativeHost, command: string, args: string[], waitMs: number, input?: string, options: SpawnOptions = {}): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = host.spawn(command, args, { detached: true, env: host.env, stdio: input === undefined ? "ignore" : ["pipe", "ignore", "pipe"], ...options });
    const stderr = stderrTail(child);
    let settled = false;
    const settle = (outcome: Outcome) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      // The background copy may still hold stderr: keep draining it without keeping this process alive.
      child.stderr?.unref?.();
      resolve(outcome);
    };
    const timer = setTimeout(() => settle({ status: "running", child }), waitMs);
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") { settle({ status: "missing" }); return; }
      settled = true; clearTimeout(timer); reject(error);
    });
    child.once("exit", (code, signal) => {
      const exited = () => settle({ status: "exited", code, signal, stderr: stderr() });
      if (code === 0 || !child.stderr || child.stderr.readableEnded) { exited(); return; }
      // A failed helper's last words can still be in the pipe.
      const flush = setTimeout(exited, 100);
      child.stderr.once("end", () => { clearTimeout(flush); exited(); });
    });
    // A helper that stops reading reports why through its exit status.
    child.stdin?.once("error", () => {});
    child.stdin?.end(input);
  });
}

const NO_DISPLAY = "This session has no graphical display (WAYLAND_DISPLAY and DISPLAY are unset)";
const headless = (env: NodeJS.ProcessEnv) => !env.WAYLAND_DISPLAY && !env.DISPLAY;
const XDG_OPEN_FAILURES: Record<number, string> = { 1: "it rejected the request", 2: "the file does not exist", 3: "no application is available to open it", 4: "the application that should open it failed" };

async function xdgOpen(host: NativeHost, target: string): Promise<void> {
  const outcome = await detached(host, "xdg-open", [target], host.launchGraceMs);
  if (outcome.status === "missing") throw new Error("xdg-open was not found. Install xdg-utils with your package manager to open links and files from Moguri.");
  if (outcome.status === "running") { outcome.child.unref(); return; }
  if (outcome.code === 0) return;
  const reason = outcome.signal ? `it was stopped by ${outcome.signal}` : XDG_OPEN_FAILURES[outcome.code ?? -1] ?? `it exited with status ${outcome.code}`;
  throw new Error(`xdg-open could not open ${target}: ${reason}.${headless(host.env) ? ` ${NO_DISPLAY}.` : ""}`);
}

type ClipboardTool = [command: string, args: string[]];
const WAYLAND_TOOLS: ClipboardTool[] = [["wl-copy", ["--type", "text/plain"]]];
const X11_TOOLS: ClipboardTool[] = [["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];

function terminalCopy(host: NativeHost, text: string): string {
  const advice = "Run Moguri in a desktop session with wl-clipboard, xclip or xsel installed, or in a terminal that supports OSC 52.";
  if (!host.terminalClipboard) throw new Error(`${NO_DISPLAY} and no terminal to copy through. ${advice}`);
  const bytes = Buffer.byteLength(text);
  if (bytes > OSC52_MAX_BYTES) throw new Error(`${NO_DISPLAY}, and this text (${bytes} bytes) is larger than the ${OSC52_MAX_BYTES} bytes a terminal clipboard copy can carry. Nothing was copied.`);
  if (!host.terminalClipboard(text)) throw new Error(`${NO_DISPLAY} and this terminal does not accept clipboard copies (OSC 52). ${advice}`);
  return "Sent to your terminal's clipboard (OSC 52). If pasting gives something else, the terminal blocked it.";
}
async function linuxCopy(host: NativeHost, text: string): Promise<string | void> {
  if (headless(host.env)) return terminalCopy(host, text);
  // Under Wayland the X11 tools still reach the clipboard through XWayland when wl-copy is not installed.
  for (const [command, args] of [...(host.env.WAYLAND_DISPLAY ? WAYLAND_TOOLS : []), ...(host.env.DISPLAY ? X11_TOOLS : [])]) {
    const outcome = await detached(host, command, args, host.clipboardTimeoutMs, text);
    if (outcome.status === "missing") continue;
    if (outcome.status === "running") {
      outcome.child.kill("SIGKILL");
      throw new Error(`${command} did not finish within ${host.clipboardTimeoutMs / 1000} s, so the copy is not confirmed. It was stopped.`);
    }
    if (outcome.code !== 0) throw new Error(`${command} failed (${outcome.signal ?? outcome.code}): ${outcome.stderr || "it did not say why"}`);
    return;
  }
  throw new Error("No clipboard tool was found. Install wl-clipboard (Wayland), or xclip or xsel (X11), with your package manager, then copy again.");
}

/** The .deb puts moguri-desktop on PATH. An AppImage installs nothing, so it is found only when this program runs from it. */
function desktopCommand({ env, location }: NativeHost): string {
  return env.APPIMAGE && env.APPDIR && location.startsWith(env.APPDIR + sep) ? env.APPIMAGE : "moguri-desktop";
}
async function openLinuxApp(host: NativeHost): Promise<void> {
  const command = desktopCommand(host), outcome = await detached(host, command, [], host.launchGraceMs);
  if (outcome.status === "missing") throw new Error(`The Moguri desktop app is not installed: ${command} was not found. Install the .deb from https://github.com/moguri-dev/moguri/releases, or open your Moguri AppImage yourself.`);
  if (outcome.status === "running") { outcome.child.unref(); return; }
  if (outcome.code === 0) return;
  throw new Error(`The Moguri desktop app did not open: ${command} ${outcome.signal ? `was stopped by ${outcome.signal}` : `exited with status ${outcome.code}`}. ${headless(host.env) ? `${NO_DISPLAY}.` : "Run it in a terminal to see why."}`);
}

const linux = (host: NativeHost): PlatformActions => ({
  browser: (href) => xdgOpen(host, href),
  // xdg-open reads a leading dash as one of its own options.
  file: (path) => xdgOpen(host, path.startsWith("-") ? `./${path}` : path),
  copy: (text) => linuxCopy(host, text),
  openApp: () => openLinuxApp(host),
});

/** What opens in a viewer. Windows runs scripts, programs, shortcuts and installers when they are opened, so any other type is shown in its folder. */
const WINDOWS_VIEWED = /\.(?:txt|md|markdown|log|json|jsonl|csv|tsv|ya?ml|toml|diff|patch|html?|pdf|png|jpe?g|gif|webp|bmp|tiff?|ico|svg|mp[34]|m4[av]|mov|webm|wav|ogg|docx|xlsx|pptx|od[tsp])$/i;
/** Set-Clipboard from the exact UTF-8 bytes on standard input: clip.exe guesses the encoding and a console code page would change them. */
const SET_CLIPBOARD = "$ErrorActionPreference = 'Stop'; $text = (New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false))).ReadToEnd(); if ($text) { Set-Clipboard -Value $text } else { Set-Clipboard -Value $null }";
/** A tool of Windows itself by its full path, so nothing on PATH or in the current folder can take its place. */
const windowsTool = ({ env }: NativeHost, ...path: string[]) => win32.join(env.SystemRoot ?? "C:\\Windows", ...path);

async function windowsRun(host: NativeHost, command: string, args: string[], options: SpawnOptions = {}): Promise<Outcome> {
  const outcome = await detached(host, command, args, host.launchGraceMs, undefined, options);
  if (outcome.status === "missing") throw new Error(`Windows could not find ${command}.`);
  if (outcome.status === "running") outcome.child.unref();
  return outcome;
}
async function openWindowsFile(host: NativeHost, path: string): Promise<void> {
  const target = win32.resolve(path);
  if (!await host.exists(target)) throw new Error(`${target} could not be opened: the file does not exist.`);
  // Explorer reads its command line itself, so the quotes belong around the path only. A Windows path cannot contain one. Its exit status is always 1.
  await windowsRun(host, windowsTool(host, "explorer.exe"), [WINDOWS_VIEWED.test(target) ? `"${target}"` : `/select,"${target}"`], { windowsVerbatimArguments: true });
}
async function windowsCopy(host: NativeHost, text: string): Promise<void> {
  const outcome = await detached(host, windowsTool(host, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-STA", "-Command", SET_CLIPBOARD],
    host.clipboardTimeoutMs, text, { detached: false, windowsHide: true });
  if (outcome.status === "missing") throw new Error("Windows PowerShell was not found, so nothing was copied.");
  if (outcome.status === "running") {
    outcome.child.kill("SIGKILL");
    throw new Error(`Windows did not finish copying within ${host.clipboardTimeoutMs / 1000} s, so the copy is not confirmed. It was stopped.`);
  }
  if (outcome.code !== 0) throw new Error(`Windows did not copy the text (${outcome.signal ?? outcome.code}): ${outcome.stderr || "it did not say why"}`);
}
async function openWindowsApp(host: NativeHost): Promise<void> {
  const local = host.env.LOCALAPPDATA, app = local && win32.join(local, "Programs", "Moguri", "Moguri.exe");
  if (!app || !await host.exists(app)) throw new Error(`The Moguri desktop app is not installed${app ? `: ${app} was not found` : ""}. Install it from https://github.com/moguri-dev/moguri/releases.`);
  const outcome = await windowsRun(host, app, []);
  if (outcome.status === "exited" && outcome.code !== 0) throw new Error(`The Moguri desktop app did not open: ${app} exited with status ${outcome.code}.`);
}

const windows = (host: NativeHost): PlatformActions => ({
  // Not explorer.exe, which opens a folder instead of a link that contains a query. The href is one word without spaces or quotes.
  browser: async (href) => {
    const outcome = await windowsRun(host, windowsTool(host, "System32", "rundll32.exe"), ["url.dll,FileProtocolHandler", href]);
    if (outcome.status === "exited" && outcome.code !== 0) throw new Error(`Windows could not open ${href}: rundll32.exe exited with status ${outcome.code}.`);
  },
  file: (path) => openWindowsFile(host, path),
  copy: (text) => windowsCopy(host, text),
  openApp: () => openWindowsApp(host),
});

const unsupported = (platform: NodeJS.Platform): PlatformActions => {
  const refuse = (action: string) => async (): Promise<never> => { throw new Error(`${action} is not supported on ${platform} yet. The Moguri terminal UI supports macOS, Linux and Windows.`); };
  return { browser: refuse("Opening a browser"), file: refuse("Opening a file"), copy: refuse("Copying to the clipboard"), openApp: refuse("Opening the Moguri app") };
};
const platforms: Partial<Record<NodeJS.Platform, (host: NativeHost) => PlatformActions>> = { darwin, linux, win32: windows };

/** The default-application, clipboard and desktop-app bindings of the platform this TUI runs on. */
export function createNativeActions(overrides: Partial<NativeHost> = {}): TuiNativeActions {
  const host: NativeHost = { platform: process.platform, env: process.env, location: fileURLToPath(import.meta.url), spawn,
    exists: (path) => access(path).then(() => true, () => false), clipboardTimeoutMs: process.platform === "win32" ? 15_000 : 5000, launchGraceMs: 3000, ...overrides };
  const actions = (platforms[host.platform] ?? (() => unsupported(host.platform)))(host);
  return {
    ...actions,
    browser: async (url) => {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Only HTTP(S) browser URLs are supported.");
      await actions.browser(parsed.href);
    },
    saveExport: saveArtifactExport,
  };
}
