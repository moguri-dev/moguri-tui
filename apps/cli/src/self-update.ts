import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ManualUpdate } from "@moguri-dev/sdk";
import { TUI_BUILD, bundledAppRoot } from "./build-info.ts";

/**
 * Standalone TUI updates (D85). A TUI inside the desktop app updates with the app; a standalone install checks the public
 * moguri-tui GitHub releases, downloads the newer stable tarball (npm) or prefetches the formula (Homebrew) in the
 * background, and applies it only when the user restarts. Snoozing hides the prompt for that version until a time.
 */
export type InstallKind = "bundled" | "homebrew" | "npm" | "source";
export const TUI_RELEASE_REPOSITORY = "moguri-dev/moguri-tui";
export const CHECK_INTERVAL_MS = 4 * 60 * 60_000;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

export interface ReadyUpdate { version: string; archive: string | null; sha512: string | null; readyAt: string }
export interface UpdateState { checkedAt: string | null; ready: ReadyUpdate | null; snoozedVersion: string | null; snoozedUntil: string | null; diagnostic: string | null }
export interface UpdaterOptions {
  kind?: InstallKind; currentVersion?: string; cacheDir?: string; now?: () => number;
  platform?: NodeJS.Platform; fetch?: typeof fetch; run?: (command: string, args: string[]) => Promise<string>;
}

/** The Linux and Windows desktop packages keep the app under resources/app. npm must never update the copy inside them. */
const PACKAGED_APP = "/resources/app/node_modules/@moguri-dev/tui/";
export function installKind(location = fileURLToPath(import.meta.url), version = TUI_BUILD.version): InstallKind {
  if (bundledAppRoot(location) || location.replaceAll("\\", "/").includes(PACKAGED_APP)) return "bundled";
  if (version === "source") return "source";
  return /\/Cellar\/moguri-tui\//.test(location) ? "homebrew" : "npm";
}
export const updateCacheDir = (): string => process.env.MOGURI_TUI_UPDATE_DIR ??
  (process.platform === "darwin" ? join(homedir(), "Library", "Caches", "Moguri", "tui-updates") :
    // Beside the service's own private folder in %LOCALAPPDATA%, never inside it.
    process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Moguri Updates", "tui") : join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "moguri", "tui-updates"));

const STABLE = /^v?(\d+)\.(\d+)\.(\d+)$/;
/** Positive when a is a newer stable version than b. Prereleases are never offered to stable installs. */
export function newerStable(a: string, b: string): boolean {
  const left = STABLE.exec(a), right = /^v?(\d+)\.(\d+)\.(\d+)/.exec(b);
  if (!left || !right) return false;
  for (let index = 1; index <= 3; index++) if (Number(left[index]) !== Number(right[index])) return Number(left[index]) > Number(right[index]);
  return b.includes("-");
}
const empty = (): UpdateState => ({ checkedAt: null, ready: null, snoozedVersion: null, snoozedUntil: null, diagnostic: null });
export async function readUpdateState(cacheDir = updateCacheDir()): Promise<UpdateState> {
  try { return { ...empty(), ...JSON.parse(await readFile(join(cacheDir, "state.json"), "utf8")) as Partial<UpdateState> }; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty(); throw error; }
}
async function writeState(cacheDir: string, state: UpdateState): Promise<UpdateState> {
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const temporary = join(cacheDir, `state.${process.pid}.json`);
  await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temporary, join(cacheDir, "state.json"));
  return state;
}
const defaultRun = async (command: string, args: string[]) => (await promisify(execFile)(command, args, { timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024 })).stdout;

interface Release { tag_name: string; draft: boolean; prerelease: boolean; assets: Array<{ name: string; size: number; browser_download_url: string }> }
async function download(fetcher: typeof fetch, url: string, limit: number): Promise<Buffer> {
  const response = await fetcher(url, { headers: { Accept: "application/octet-stream" }, redirect: "follow", signal: AbortSignal.timeout(5 * 60_000) });
  if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error("The download is larger than expected.");
  return bytes;
}

/** One background check: at most every four hours unless forced. It never installs anything. */
export async function checkForUpdate(options: UpdaterOptions = {}, force = false): Promise<UpdateState> {
  const kind = options.kind ?? installKind(), current = options.currentVersion ?? TUI_BUILD.version, cacheDir = options.cacheDir ?? updateCacheDir();
  const now = options.now ?? Date.now, fetcher = options.fetch ?? fetch, run = options.run ?? defaultRun;
  const state = await readUpdateState(cacheDir);
  if (kind === "bundled" || kind === "source") return state;
  if (!force && state.checkedAt && now() - Date.parse(state.checkedAt) < CHECK_INTERVAL_MS) return state;
  const checkedAt = new Date(now()).toISOString();
  try {
    const response = await fetcher(`https://api.github.com/repos/${TUI_RELEASE_REPOSITORY}/releases?per_page=20`,
      { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`GitHub releases returned HTTP ${response.status}.`);
    const releases = (await response.json()) as Release[];
    const latest = releases.filter((release) => !release.draft && !release.prerelease && newerStable(release.tag_name, current))
      .sort((a, b) => newerStable(a.tag_name, b.tag_name) ? -1 : 1)[0];
    if (!latest) return writeState(cacheDir, { ...state, checkedAt, diagnostic: null, ...(state.ready && !newerStable(state.ready.version, current) ? { ready: null } : {}) });
    const version = latest.tag_name.replace(/^v/, "");
    if (state.ready?.version === version) return writeState(cacheDir, { ...state, checkedAt, diagnostic: null });
    if (kind === "homebrew") {
      await run("brew", ["fetch", "--formula", "moguri-tui"]);
      return writeState(cacheDir, { checkedAt, ready: { version, archive: null, sha512: null, readyAt: checkedAt }, snoozedVersion: null, snoozedUntil: null, diagnostic: null });
    }
    const name = `moguri-dev-tui-${version}.tgz`, archive = latest.assets.find((asset) => asset.name === name), sums = latest.assets.find((asset) => asset.name === "SHA512SUMS");
    if (!archive || !sums) throw new Error(`Release ${latest.tag_name} has no ${name} with SHA512SUMS.`);
    const expected = (await download(fetcher, sums.browser_download_url, 64 * 1024)).toString("utf8").split("\n")
      .map((line) => line.trim().split(/\s+/)).find(([, file]) => file && basename(file.replace(/^\*/, "")) === name)?.[0];
    if (!expected || !/^[a-f0-9]{128}$/.test(expected)) throw new Error(`SHA512SUMS has no digest for ${name}.`);
    const bytes = await download(fetcher, archive.browser_download_url, MAX_ARCHIVE_BYTES);
    if (createHash("sha512").update(bytes).digest("hex") !== expected) throw new Error(`${name} does not match its published SHA-512. It was discarded.`);
    const directory = join(cacheDir, version), path = join(directory, name);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(`${path}.partial`, bytes, { mode: 0o600 }); await rename(`${path}.partial`, path);
    if (state.ready?.archive && state.ready.version !== version) await rm(join(cacheDir, state.ready.version), { recursive: true, force: true });
    return writeState(cacheDir, { checkedAt, ready: { version, archive: path, sha512: expected, readyAt: checkedAt }, snoozedVersion: null, snoozedUntil: null, diagnostic: null });
  } catch (error) {
    return writeState(cacheDir, { ...state, checkedAt, diagnostic: error instanceof Error ? error.message : "The update check failed." });
  }
}
/** The update to offer now: downloaded, newer than this install and not snoozed. */
export function pendingUpdate(state: UpdateState, now = Date.now(), current = TUI_BUILD.version): ReadyUpdate | null {
  if (!state.ready || !newerStable(state.ready.version, current)) return null;
  return snoozed(state, state.ready.version, now) ? null : state.ready;
}
/** Hides the prompt for this version until a time. A bundled TUI records the app version it snoozed the same way. */
export async function snoozeUpdate(until: Date, version?: string, cacheDir = updateCacheDir()): Promise<UpdateState> {
  const state = await readUpdateState(cacheDir);
  return writeState(cacheDir, { ...state, snoozedVersion: version ?? state.ready?.version ?? null, snoozedUntil: until.toISOString() });
}
export const snoozed = (state: UpdateState, version: string, now = Date.now()): boolean =>
  state.snoozedVersion === version && state.snoozedUntil !== null && now < Date.parse(state.snoozedUntil);
/** Tomorrow at 9:00 local time, the "later today" snooze's longer sibling. */
export const tomorrowMorning = (now = new Date()): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9);
/** An update the user installs by running a command, whoever offers it. */
export type UpdateCommand = Omit<ManualUpdate, "method">;
/** npm on Windows cannot replace files a running program has loaded, and this TUI and the service it shares have. The user runs the command once both ended. */
export function manualUpdate(ready: ReadyUpdate, kind = installKind(), platform: NodeJS.Platform = process.platform): UpdateCommand | null {
  if (platform !== "win32" || kind !== "npm" || !ready.archive) return null;
  return { version: ready.version, command: `npm install --global --no-fund --no-audit "${ready.archive}"`,
    reason: "Windows can't replace Moguri while it runs. Quit every moguri, run moguri service stop, which ends running work, then run the command.",
    releaseNotesUrl: `https://github.com/${TUI_RELEASE_REPOSITORY}/releases/tag/v${ready.version}` };
}
export function applyCommand(kind: InstallKind, ready: ReadyUpdate): [string, string[]] {
  if (kind === "homebrew") return ["brew", ["upgrade", "moguri-tui"]];
  if (kind === "npm" && ready.archive) return ["npm", ["install", "--global", "--no-fund", "--no-audit", ready.archive]];
  throw new Error("This install updates with the Moguri app. Open Moguri to install the update.");
}
/** Re-verifies the downloaded archive, installs it with its package manager and clears the prompt. The caller restarts. */
export async function applyUpdate(options: UpdaterOptions = {}): Promise<string> {
  const kind = options.kind ?? installKind(), cacheDir = options.cacheDir ?? updateCacheDir(), run = options.run ?? defaultRun;
  const state = await readUpdateState(cacheDir), ready = state.ready;
  if (!ready) throw new Error("No downloaded update is waiting.");
  if (ready.archive && createHash("sha512").update(await readFile(ready.archive)).digest("hex") !== ready.sha512) {
    await writeState(cacheDir, { ...state, ready: null, diagnostic: "The downloaded update changed on disk and was discarded." });
    throw new Error("The downloaded update changed on disk and was discarded. Nothing was installed.");
  }
  const manual = manualUpdate(ready, kind, options.platform);
  if (manual) throw new Error(`${manual.reason} ${manual.command}`);
  const [command, args] = applyCommand(kind, ready);
  await run(command, args);
  await writeState(cacheDir, { ...state, ready: null, snoozedVersion: null, snoozedUntil: null, diagnostic: null });
  if (ready.archive) await rm(join(cacheDir, ready.version), { recursive: true, force: true });
  return ready.version;
}
