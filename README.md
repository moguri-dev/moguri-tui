# Moguri TUI

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE.md)
![Platform: macOS arm64, Linux, Windows x64](https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20Linux%20%7C%20Windows%20x64-lightgrey.svg)
![Status: beta](https://img.shields.io/badge/status-beta-blue.svg)

`@moguri-dev/tui` is the terminal UI and the `moguri` command-line interface of
[Moguri](https://github.com/moguri-dev), a model-agnostic AI harness for
engineering work. Both are clients of
[`@moguri-dev/sdk`](https://github.com/moguri-dev/moguri-sdk), which ships the
local control-plane service, the runtime and the workers. The
[Moguri desktop app](https://github.com/moguri-dev/moguri) bundles this
package and installs the `moguri` command.

> [!NOTE]
> This is a **beta** for macOS on Apple silicon, Linux on x64 and arm64, and
> Windows on x64 (Node.js 26). Linux needs a Secret Service keyring and Windows
> needs Git for Windows. Neither has the Sandbox environment, virtual disks or
> Stainless. See [platforms](docs/platforms.md). The package is published only
> to GitHub Packages; nothing is on npmjs yet.

## Install

The package lives on the GitHub Packages npm registry, which needs a classic
token with `read:packages` even for public packages. Map the scope and install
it globally:

```sh
npm config set @moguri-dev:registry https://npm.pkg.github.com
npm install -g @moguri-dev/tui
```

Put the token in your user `~/.npmrc` as
`//npm.pkg.github.com/:_authToken=...`, never in a committed file. The value
can be `${NODE_AUTH_TOKEN}` to read the token from that environment variable.
The `moguri` command runs on the current Node.js, which must be
`>=26.4.0 <27`.

## Use

```sh
moguri --help                                    # every command
moguri tui --project /absolute/path/to/project   # the terminal UI
moguri serve --pair                              # run Moguri without a window, for your other computers
moguri worker --stdio                            # on an SSH host: the SDK's remote worker bridge
```

In the TUI, `/connect` (or Ctrl+L) lists the model providers you can connect, `/models` selects a model (type to filter the
list, grouped by provider; Ctrl+T stars a model so it is listed first; older versions are under **More models**) and `/help` lists commands. `/models claude` (or `moguri models claude`) shows the installed Claude Code version, updates it and turns automatic updates on or off. `/usage accounts` keeps several Claude or Codex accounts, `/external` watches and steers Claude Code sessions started outside Moguri, answers their questions and follows them for phone notifications, and `/review-notes run` shows what an independent review sends and costs before it starts; `/review-notes pr PROJECT NUMBER` (or `moguri review`) does the same for a GitHub pull request without a chat ([details](docs/architecture/themes-and-tui.md)). The TUI, the CLI and the desktop app share one local service and the
same sessions. In a new profile, `/profile import SOURCE_ID` (or
`moguri profile import SOURCE_ID --profile NEW_ID`) reviews another profile's
model keys, endpoints, skill sources and repositories; repeating it with the
review digest and the chosen items copies only those. Sign-ins are never
copied. While the session disk is on, the status line shows its live usage. `moguri desktop` works only from a Moguri desktop source
checkout; otherwise open the installed app. On Linux, opening links and files
needs `xdg-utils` and copying needs `wl-clipboard`, `xclip` or `xsel`; Windows
needs nothing more
([platforms](docs/platforms.md)).

`/one-chat` is one place to write for every project. Say what you want, with files
(`/attach-file`) and work commands such as `/review`, and Moguri starts it in the
right project. `/one-chat tasks` replies to a task, opens it or says it went to
the wrong project; `/one-chat projects` and `/one-chat github` list your projects
and their open pull requests and alerts. It is experimental and off by default:
`/one-chat on` turns it on, and the terminal then starts in it.

To work with Moguri on another computer, start `moguri serve --pair` there and
pair it with `/hosts add ADDRESS CODE`
([setup](https://github.com/moguri-dev/moguri-sdk/blob/main/docs/headless-host.md)).
`/computers` then lists every paired computer and the chats of all of them, those
that need you first. Enter works on that computer; `/computers here` comes back.
Work on both sides goes on. `moguri hosts` does the pairing from a script.

`/about` and `moguri about` print the exact TUI, SDK and protocol versions with
their commits. Standalone installs (npm, Homebrew) check GitHub releases for a
newer stable TUI, download and verify it in the background, and show a notice:
press F1 to restart into it, or snooze it for an hour or until tomorrow
(`moguri update status|check|apply|snooze`). On Windows F1 shows the npm command
to run instead, because npm can't replace files a running Moguri uses. A TUI bundled in the desktop app
follows the app's own updates; when the app can't replace itself (such as a `.deb`),
F1 shows the command to run and copies it. Turn this off with the automatic updates setting.
Inside the app, `moguri --version` prints the app's version; a standalone
install prints its own.

Coding agents can drive Moguri too: `moguri agent-context` prints a JSON
contract, `moguri sessions create|send|wait|status|ls|attach --json` start,
prompt and wait for sessions with stable exit codes, `moguri agent-mcp` serves
the same operations as MCP tools, and `moguri agent-skill` prints the skill
that teaches an agent to use them. See [the agent CLI](docs/agent-cli.md).

## Documentation

- [Supported platforms, prerequisites and limits](docs/platforms.md)
- [Agent-operable CLI, MCP tools and skill](docs/agent-cli.md)
- [Development](docs/development.md) and [releasing](docs/releasing.md)
- [Terminal UI and themes](docs/architecture/themes-and-tui.md) and the
  [command launcher](docs/architecture/cli-launcher.md)
- [Third-party components](docs/third-party.md)
- [SDK reference](https://github.com/moguri-dev/moguri-sdk/blob/main/docs/sdk.md)
- Product setup, settings and roadmap: the
  [desktop documentation](https://github.com/moguri-dev/moguri/blob/main/docs/README.md)

## Contributing, security and license

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md),
[ACCESSIBILITY.md](ACCESSIBILITY.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). Moguri's own code is MIT licensed
([LICENSE.md](LICENSE.md)); third-party code keeps its own licenses, listed in
[third-party components](docs/third-party.md).
