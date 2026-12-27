// Generated Claude Code stand-in: version, sign-in state, session listing, model list and updater only. It never runs a turn or uses the network.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

// { version, models, agents: "[]" | null, update: { code, output, set } }, which a test may change at any time.
const file = process.env.FAKE_CLAUDE_STATE, state = JSON.parse(readFileSync(file, "utf8")), args = process.argv.slice(2);
appendFileSync(`${file}.log`, `${args[0]}\n`);
const say = (text, code = 0) => { process.stdout.write(`${text}\n`); process.exitCode = code; };
if (args[0] === "--version") say(`${state.version} (Claude Code)`);
else if (args[0] === "auth") say(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" }));
else if (args[0] === "agents") say(state.agents ?? "generated listing failure", state.agents === null ? 1 : 0);
else if (args[0] === "update") {
  const { code = 0, output = "", set = {} } = state.update ?? {};
  writeFileSync(file, JSON.stringify({ ...state, ...set }));
  say(output, code);
} else createInterface({ input: process.stdin }).on("line", (line) => {
  const { type, request_id, request } = JSON.parse(line);
  if (type === "control_request" && request?.subtype === "initialize") say(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response: { models: state.models } } }));
});
