import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultClaudeAgentSettings, MoguriSdk } from "@moguri-dev/sdk";
import { setupFixture, waitFor } from "../fixture.ts";
import { ciTime } from "./time-scale.ts";

export interface GeneratedClaudeState { version: string; models: { value: string; resolvedModel: string; displayName: string; description: string }[]; agents?: string | null; update?: { code?: number; output?: string; set?: Partial<GeneratedClaudeState> } }
/** What a generated Claude Code reports: `sonnet` and `opus` with the version they run now, and exact older versions. */
export const generatedModels = (opus: string, ...older: string[]): GeneratedClaudeState["models"] => [
  { value: "sonnet", resolvedModel: "claude-sonnet-9", displayName: "Sonnet", description: "" }, { value: "opus", resolvedModel: opus, displayName: "Opus", description: "" },
  ...older.map((value) => ({ value, resolvedModel: value, displayName: value, description: "" }))];

/** A profile whose Claude Agent runs a generated Claude Code, installed where npm would put it, with 9.0.2 as the newest release. */
export async function claudeCodeFixture(state: GeneratedClaudeState) {
  const home = await mkdtemp(join(tmpdir(), "moguri-generated-claude-")), file = join(home, "claude-state.json");
  const folder = join(home, "node_modules", "@anthropic-ai", "claude-code"), executable = join(folder, "claude");
  const set = (value: GeneratedClaudeState) => writeFile(file, JSON.stringify({ agents: "[]", ...value }));
  await mkdir(folder, { recursive: true }); await set(state);
  await writeFile(executable, `#!/bin/sh\nFAKE_CLAUDE_STATE='${file}' exec '${process.execPath}' '${fileURLToPath(new URL("./fake-claude.mjs", import.meta.url))}' "$@"\n`); await chmod(executable, 0o755);
  const fixture = await setupFixture({ exposeModels: true, responseMode: "text", platform: { claudeAgent: { executable, environment: { PATH: process.env.PATH, HOME: home }, latestVersion: async () => "9.0.2" } } });
  const sdk = await new MoguriSdk(fixture.service.connection).ready(), settings = sdk.settings.get()!;
  await sdk.settings.update({ ...settings.values, claudeAgent: { ...defaultClaudeAgentSettings(), enabled: true, transport: "stream-json" } }, settings.revision);
  await waitFor(() => sdk.models.claudeInstallation()?.latest && sdk.getState().snapshot?.provider.models.some((model) => model.id === "claude-agent.opus"), ciTime(15_000));
  return { ...fixture, sdk, set, calls: async () => (await readFile(`${file}.log`, "utf8")).trim().split("\n"),
    close: async () => { await fixture.close(); await rm(home, { recursive: true, force: true }); } };
}
