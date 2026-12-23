import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROTOCOL_VERSION, SDK_BUILD, aboutText, type BuildInfo } from "@moguri-dev/sdk";

declare const __MOGURI_BUILD_VERSION__: string | undefined;
declare const __MOGURI_BUILD_COMMIT__: string | undefined;

/** Stamped by scripts/build.mjs; unbuilt sources report `source`. */
export const TUI_BUILD: BuildInfo = {
  name: "@moguri-dev/tui",
  version: typeof __MOGURI_BUILD_VERSION__ === "string" ? __MOGURI_BUILD_VERSION__ : "source",
  commit: typeof __MOGURI_BUILD_COMMIT__ === "string" && /^[a-f0-9]{40}$/.test(__MOGURI_BUILD_COMMIT__) ? __MOGURI_BUILD_COMMIT__ : null,
};

/** Moguri.app/Contents/Resources/app on macOS, and resources/app beside the program on Linux and Windows. */
const BUNDLED = /^(.*[\\/](?:Contents[\\/]Resources|resources)[\\/]app)[\\/]node_modules[\\/]@moguri-dev[\\/]tui[\\/]/;
/** The desktop app root when this package ships inside the desktop app, or null for a standalone install. */
export function bundledAppRoot(location = fileURLToPath(import.meta.url)): string | null {
  return BUNDLED.exec(location)?.[1] ?? null;
}
/** The desktop build that bundles this TUI, read from the app's own build stamp. */
export function desktopBuild(root = bundledAppRoot()): BuildInfo | null {
  if (!root) return null;
  try {
    const stamp: unknown = JSON.parse(readFileSync(join(root, "dist", "build-info.json"), "utf8"));
    if (stamp && typeof stamp === "object" && "version" in stamp && typeof stamp.version === "string") {
      const commit = "commit" in stamp && typeof stamp.commit === "string" && /^[a-f0-9]{40}$/.test(stamp.commit) ? stamp.commit : null;
      return { name: "Moguri desktop", version: stamp.version, commit };
    }
  } catch { /* An older app has no stamp; fall back to its package version. */ }
  try { return { name: "Moguri desktop", version: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, commit: null }; }
  catch { return null; }
}
/** What the `moguri` command reports as its version: the app's when it ships inside Moguri.app, its own when standalone. */
export const commandBuild = (root = bundledAppRoot()): BuildInfo => desktopBuild(root) ?? TUI_BUILD;
/** `/about` and `moguri about`: the desktop that bundles this client, if any, then the client, the SDK and the protocol. */
export const tuiAbout = (root = bundledAppRoot()): string => aboutText([...new Set([commandBuild(root), TUI_BUILD, SDK_BUILD])], PROTOCOL_VERSION);
