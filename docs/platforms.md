# Platforms

| Platform | Status |
| --- | --- |
| macOS on Apple silicon | The qualified platform. The full suite runs here, and the Moguri desktop app bundles this package. |
| Linux on x64 and arm64 | Works: Local and Remote sessions, terminals, restart recovery, and the terminal UI's open, clipboard and desktop-app actions. It needs a Secret Service keyring and lacks some macOS features; see [limits](#limits). |
| Windows on x64 | Works: Local and Remote sessions, terminals, restart recovery, and the terminal UI's open, clipboard and desktop-app actions. It needs Git for Windows and lacks some macOS features; see [Windows](#windows). |
| Anything else | Not supported. npm refuses to install the package there (`os` in `package.json`). |

Linux and Windows support is tracked in
[moguri-dev/moguri#161](https://github.com/moguri-dev/moguri/issues/161).

## Linux

### Prerequisites

- Node.js 26 (`>=26.4.0 <27`) and `rg` (ripgrep) on `PATH`.
- A D-Bus session bus with an unlocked Secret Service keyring (GNOME Keyring,
  KWallet or KeePassXC). The local service keeps its data key and every
  credential there, has no plain-text fallback, and does not start without it:
  `moguri tui` then stops with the reason. On a headless machine, in a container
  or over SSH, start and unlock one first
  ([how](https://github.com/moguri-dev/moguri-sdk/blob/main/docs/platform-support.md#the-keyring-is-required)).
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

### Opening the desktop app

The Moguri desktop app for Linux comes as a `.deb` and an AppImage
([installing it](https://github.com/moguri-dev/moguri/blob/main/docs/installation.md#linux)).
The terminal UI starts `moguri-desktop`, the command the `.deb` installs. When
the terminal UI itself runs from the AppImage with its `moguri tui` arguments,
it starts that same AppImage. An app that already runs shows its window.
Without `moguri-desktop` on `PATH` the notice says the app is not installed and
where to get it; an app that exits early is reported with its exit status.

A `moguri` inside either package is updated by installing the newer package. It
never offers the npm update that a standalone install gets.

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

### Limits

The SDK's [platform support](https://github.com/moguri-dev/moguri-sdk/blob/main/docs/platform-support.md)
page is the full list and says what each row was checked against.

- **Not available:** the Sandbox environment, virtual disks and Stainless. Each
  one shows its reason, and a Sandbox chat never runs as Local.
- **Not qualified:** local dictation and transcription, and automation of
  Electron apps.
- **Keep awake** holds an idle lock through `systemd-inhibit`. A desktop with
  its own idle timer, or a closed lid, can still suspend.
- **Model readiness** looks for Ollama, llama.cpp and DS4 in macOS install
  locations only.
- **One user per host:** scratch folders in `/tmp/moguri` belong to the first
  user whose service creates them.
- **Not verified:** a real GNOME or KDE login, and distributions other than
  Debian 12 and Ubuntu.
- **Tests:** most terminal UI interaction suites still skip on Linux. CI runs
  the open and clipboard helpers for real on an X display (`xclip`, `xsel`,
  `xdg-open`); `wl-copy` is checked by hand under a headless Wayland compositor,
  and starting the desktop app is covered with generated commands only. See
  [development](development.md#checks).

## Windows

### Prerequisites

- Node.js 26 (`>=26.4.0 <27`) and `rg` (ripgrep) on `PATH`.
- [Git for Windows](https://gitforwindows.org), or `winget install Git.Git`.
  Agents run their commands in its Bash. Without it, Local sessions say what to
  install and do not run; PowerShell, `cmd.exe` and WSL are never used instead.

Run `moguri tui` in Windows Terminal. Credentials are kept in Windows
Credential Manager.

### Opening links, files and the desktop app

- Links open in the default browser. Only `http` and `https` links are opened.
- Documents, images, audio and video open in their default application. Windows
  runs scripts, programs, shortcuts and installers when they are opened, so
  every other type of file is selected in its folder and not opened.
- The desktop app is started from
  `%LOCALAPPDATA%\Programs\Moguri\Moguri.exe`, where its installer puts it.

The tools behind this are Windows' own, started by their full path, so a
program with the same name on `PATH` or in the project cannot take their place.

### Clipboard

Copying runs Windows PowerShell's `Set-Clipboard`. The text goes to it through
standard input, never on a command line. A copy that does not finish within 15
seconds is stopped and reported as unconfirmed.

### Updating

npm cannot replace files that a running program has loaded, and the TUI and
the local service it shares have loaded some. So a standalone install downloads
and verifies the new version, then F1 shows the command to run. Quit every
`moguri`, run `moguri service stop`, which ends running work, and run the
command. `moguri update apply` prints the same steps.

### Limits

- **Not available:** the Sandbox environment, virtual disks, Stainless, and
  dictation and transcription. Each one shows its reason.
- A Windows computer connects to Remote hosts, but cannot be one:
  `moguri worker` refuses.
- Projects on network drives and `\\server\share` paths are refused.
- Windows on Arm is not supported.
