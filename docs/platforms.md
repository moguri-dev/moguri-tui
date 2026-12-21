# Platforms

| Platform | Status |
| --- | --- |
| macOS on Apple silicon | The qualified platform. The full suite runs here, and the Moguri desktop app bundles this package. |
| Linux | In progress, not release qualified and not usable end to end yet. The package installs, builds and passes the portable part of the suite, and the terminal UI's open and clipboard actions work, but the local service does not start on its own and Local sessions are gated. See the known gaps below. |
| Windows | Not supported. `package.json` lists only `darwin` and `linux` in `os`, so npm refuses to install it. |

Linux and Windows support is tracked in
[moguri-dev/moguri#161](https://github.com/moguri-dev/moguri/issues/161).

## Linux

### Prerequisites

- Node.js 26 (`>=26.4.0 <27`) and `rg` (ripgrep) on `PATH`.
- A D-Bus session bus with a Secret Service keyring (GNOME Keyring, KWallet or
  KeePassXC). The local service keeps credentials there.
- `xdg-utils`, for opening links and files with `xdg-open`.
- A clipboard tool: `wl-clipboard` on Wayland, `xclip` or `xsel` on X11.

```sh
sudo apt install xdg-utils wl-clipboard xclip      # Debian, Ubuntu
sudo dnf install xdg-utils wl-clipboard xclip      # Fedora
sudo pacman -S xdg-utils wl-clipboard xclip        # Arch
```

### Opening links and files

The terminal UI runs `xdg-open` for links and files. Only `http` and `https`
links are opened. `xdg-open` runs in its own session, away from the terminal,
so a text browser cannot take over the TUI's screen. Some setups keep
`xdg-open` in the foreground with the application it starts; the TUI stops
waiting after 3 seconds and leaves it running.

When it fails, the notice says why: `xdg-open` is not installed, the file does
not exist, no application is available, or the session has no graphical
display (`WAYLAND_DISPLAY` and `DISPLAY` are unset).

### Clipboard

Copying picks the first tool that is installed:

1. `wl-copy` when `WAYLAND_DISPLAY` is set.
2. `xclip`, then `xsel`, when `DISPLAY` is set. Under Wayland this covers a
   missing `wl-copy` through XWayland.

The text goes to the tool through standard input, never through a shell or a
command line. The tool keeps a background process that owns the clipboard, so
the text stays available after the TUI exits, until something else is copied.
An installed tool that fails is reported with its own message. A tool that does
not finish within 5 seconds is stopped and the copy is reported as unconfirmed.
With no tool installed, the notice names the packages to install.

A session with no display at all, such as SSH, a container or a console, has
no clipboard tool to run. There the TUI asks the terminal itself to copy, with
the OSC 52 escape sequence, when its output is a terminal and the text is at
most 74,994 bytes. The terminal decides whether to accept it: terminal
multiplexers and some terminals drop the request without an answer. The notice
then says the copy went through the terminal instead of "Copied.", and a
terminal that reports no OSC 52 support gets an error instead.

### Known gaps

Checked with `@moguri-dev/sdk` 0.35.1 in a Debian 12 arm64 container and on the
Ubuntu CI runner. No GNOME, KDE or other full desktop session has been tested.

- **Local service startup.** The SDK starts the local service with a minimal
  environment that leaves out `DBUS_SESSION_BUS_ADDRESS` and `XDG_RUNTIME_DIR`.
  The service then cannot reach the keyring and exits, and `moguri tui` reports
  `Moguri service exited with code 1 before becoming ready` with the path of
  `service.log`. A service started from a shell that has the session
  environment works, and the TUI connects to it. This needs a fix in
  moguri-sdk.
- **Local sessions.** The SDK reports the Local environment as not ready on
  Linux. Sending a prompt shows its reason, `Local supervision is validated on
  macOS only in this checkpoint.`, and keeps the draft.
- **macOS-only SDK features.** Sandbox, virtual disks, keep awake, Stainless and
  the desktop app's updates run on macOS only.
- **Desktop app.** There is no Linux desktop app. The action that opens it
  says so, and `moguri desktop` runs only from a desktop source checkout.
- **Tests.** Most terminal UI interaction suites still skip on Linux, because
  they run Local sessions. CI runs the open and clipboard helpers for real on
  an X display (`xclip`, `xsel`, `xdg-open`); `wl-copy` is checked by hand
  under a headless Wayland compositor. See
  [development](development.md#checks).
