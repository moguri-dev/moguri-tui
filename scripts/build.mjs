import { build } from "esbuild";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { writeThirdPartyNotices } from "./third-party-notices.mjs";

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
const bundle = (options) => build({ ...options, metafile: true });
// Dependencies stay external: the service, runtime and workers ship in the installed @moguri-dev/sdk package.
// About shows the exact version and commit. Release builds set MOGURI_BUILD_COMMIT; a local build reads Git.
const version = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
const commit = (() => {
  if (process.env.MOGURI_BUILD_COMMIT) return process.env.MOGURI_BUILD_COMMIT;
  try { return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
})();
if (commit && !/^[a-f0-9]{40}$/.test(commit)) throw new Error("MOGURI_BUILD_COMMIT must be a full 40-character Git commit.");
const define = { __MOGURI_BUILD_VERSION__: JSON.stringify(version), __MOGURI_BUILD_COMMIT__: JSON.stringify(commit) };
const nodeBuild = { bundle: true, platform: "node", format: "esm", target: "node26", packages: "external", define };
const bundled = await Promise.all([
  bundle({ ...nodeBuild, entryPoints: ["apps/cli/src/main.ts"], outfile: "dist/cli.mjs" }),
  bundle({ ...nodeBuild, entryPoints: ["apps/tui/src/main.tsx"], outfile: "dist/tui.mjs", jsx: "automatic", jsxImportSource: "@opentui/react" }),
]);
// The desktop's About reads this stamp from the bundled package; the CLI and TUI have it compiled in.
await writeFile("dist/build-info.json", `${JSON.stringify({ name: "@moguri-dev/tui", version, commit: commit || null }, null, 2)}\n`);
const bundledIds = bundled.flatMap((result) => Object.keys(result.metafile.inputs));
const notices = await writeThirdPartyNotices(bundledIds, "dist/THIRD_PARTY_NOTICES.md");
console.log(`Third-party notices: ${notices.length} bundled packages in dist/THIRD_PARTY_NOTICES.md.`);
console.log("Built the moguri CLI and TUI against the installed @moguri-dev/sdk.");
