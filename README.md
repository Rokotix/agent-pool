<div align="center">

<img src="build/icon.png" width="112" alt="">

# Agent Pool

**One local proxy for all your Claude and Codex accounts.**

When an account runs low on quota, new requests move to the next one, so Claude Code and Codex keep working.

[![Release](https://img.shields.io/github/v/release/Rokotix/agent-pool?style=flat-square&label=release&labelColor=0a0a0a&color=c8f169)](https://github.com/Rokotix/agent-pool/releases/latest) ![Platforms](https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-0a0a0a?style=flat-square)

[Website](https://lab.rokotix.com) · [Download](https://github.com/Rokotix/agent-pool/releases/latest) · [Development](docs/development.md)

<img src="docs/screens.png" alt="Agent Pool in demo mode: the overview with quota and activity, the account list, and the Connect settings">

</div>

## Features

- **Account rotation**: set the usage threshold, the account order and how sessions are spread.
- **Quota at a glance**: 5-hour and weekly usage for every account, with live activity.
- **One-click IDE setup**: finds VS Code, Cursor, Windsurf and any other VS Code based editor on your computer.
- **Model routes**: choose which accounts serve which models.
- **Auto order**: quota that is about to reset unused goes first.
- **Stop when out of quota**: stop on the accounts you choose instead of moving on to the next.
- **Shared rules**: one set of Markdown files for every agent that uses the pool.
- **Telegram**: get the answers of the chats you choose in your own Telegram bot, with their steps, and quota alerts if you want. Optionally answer permission prompts, write to Claude Code and change its model, effort and mode from there.
- **Keep awake**: the computer does not go to sleep while the proxy runs.
- **Remote access**: reach the pool from your other devices over your own Cloudflare Tunnel.

## Install

**macOS**

```bash
curl -fsSL https://github.com/Rokotix/agent-pool/releases/latest/download/install.sh | sh
```

**Windows and Linux**: get the `.exe`, `.AppImage` or `.deb` from the [latest release](https://github.com/Rokotix/agent-pool/releases/latest).

The app checks for updates itself.

<details>
<summary>The system blocks the first launch?</summary>

<br>

The builds are not code-signed yet.

- **macOS**, only for a `.dmg` downloaded in a browser: click Done, then System Settings → Privacy & Security → **Open Anyway**. The command above avoids this.
- **Windows**: More info → **Run anyway**.

</details>

## Get started

1. **Add your accounts.** Choose **Claude** or **Codex** and sign in through the browser.
2. **Start the proxy** with the power button.
3. **Connect your tools** in Settings → Connect: copy the command for Claude Code or Codex, or connect your IDE.

## Local by design

The app's server listens on `127.0.0.1` only, and account tokens stay in the app's data folder on your machine. Remote access is off until you set it up, and every remote device needs its own key.

## Run from source

Requires Node 22.15 or newer.

```bash
npm install
npm start          # http://127.0.0.1:4747
npm run demo       # 20 fake accounts, no proxy needed
```

Project layout, desktop builds, releases and internals are in [docs/development.md](docs/development.md).

---

The proxy is [teamclaude](https://github.com/KarpelesLab/teamclaude) (MIT), vendored in [`engine/`](engine/).
Developed by [Rokotix Labs](https://rokotix.com).
