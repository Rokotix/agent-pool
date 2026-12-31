# Agent Pool (macOS, Windows & Linux)
> Run all your Claude and Codex accounts behind one local proxy, with quota, account rotation and a Telegram bot.
> **Your accounts. Your computer. One address.**

![macOS](https://img.shields.io/badge/macOS-000000?style=for-the-badge&logo=apple&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-0078D4?style=for-the-badge)
![Linux](https://img.shields.io/badge/Linux-FCC624?style=for-the-badge&logo=linux&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-5FA04E?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-47848F?style=for-the-badge&logo=electron&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white)
![Telegram](https://img.shields.io/badge/Telegram-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)
![Cloudflare](https://img.shields.io/badge/Cloudflare-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)

<p align="center">
  <img src="docs/screens.png" width="820" alt="Agent Pool in demo mode: the overview with quota and activity, the account list, and the Connect settings">
</p>

## Features

- **Account Rotation:** When an account runs low on quota, new requests move to the next one, so Claude Code and Codex keep working. You set the threshold, the order and how sessions are spread.
- **Quota at a Glance:** 5-hour and weekly usage of every account, with live activity.
- **Auto Order:** Quota that is about to reset unused goes first.
- **Model Routes:** Choose which accounts serve which models.
- **Stop When Out of Quota:** Stop on the accounts you choose, instead of moving on to the next.
- **Connect in One Press:** Finds VS Code, Cursor, Windsurf and other editors based on VS Code, and undoes its changes when you disconnect.
- **Shared Rules:** One set of Markdown files for every agent that uses the pool.
- **Telegram:** The answers of your chats and quota alerts in your own bot. You can also answer permission prompts, write to Claude Code and change its model from there.
- **Remote Access:** Reach the pool from your other devices over your own Cloudflare Tunnel, with a key for each device.
- **Keep Awake:** The computer does not go to sleep while the proxy runs.

## Quick Start

**macOS**, in the terminal:
```bash
curl -fsSL https://github.com/Rokotix/agent-pool/releases/latest/download/install.sh | sh
```

**Windows and Linux:** get the `.exe`, `.AppImage` or `.deb` from the [latest release](https://github.com/Rokotix/agent-pool/releases/latest).

Then, in the app:

1. **Add your accounts.** Choose Claude or Codex and sign in through the browser.
2. **Start the proxy** with the power button.
3. **Connect your tools** in Settings → Connect: copy the command for Claude Code or Codex, or connect your editor.

The app looks for updates itself. The builds are not code-signed yet, so the system may stop the first launch: on Windows choose More info → **Run anyway**, on macOS System Settings → Privacy & Security → **Open Anyway**. The macOS command above avoids this.

## How It Works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-dark.svg">
    <img width="820" alt="Claude Code, Codex, editors and the Claude app send requests to the proxy of Agent Pool on your computer, which passes them to your Claude and Codex accounts. Other devices reach it through a Cloudflare Tunnel. Your Telegram bot is served by the app." src="docs/images/architecture.svg">
  </picture>
</p>

**Local by design:** the app and its proxy listen on `127.0.0.1` only, and account tokens stay in the app's data folder on your computer. Remote access is off until you set it up.

## Run from Source

With [Node.js](https://nodejs.org) 22.15 or newer:
```bash
npm install
npm start            # http://127.0.0.1:4747
npm run demo         # 20 fake accounts, no proxy needed
npm test             # the whole test suite
```

Or with Docker, as a copy to develop with that has ports and data of its own:
```bash
docker compose up -d --build            # http://localhost:4800
docker compose run --rm --build test    # the whole test suite on Linux
docker compose down                     # stop it and keep its data
```

The container does not see the programs of your computer, so [some features do not work in it](docs/development.md#docker).

## Learn More

| Document | About |
|---|---|
| [Development](docs/development.md) | Layout, tests, desktop builds, releases and how each part works |
| [Docker](docs/development.md#docker) | The setup to develop with, and signing in from it |
| [Proxy engine](engine/UPSTREAM.md) | What we changed in teamclaude |
| [Releases](https://github.com/Rokotix/agent-pool/releases) | Downloads and what is new |

The proxy is [teamclaude](https://github.com/KarpelesLab/teamclaude) ([MIT](engine/LICENSE)), kept in [`engine/`](engine/).

Developed by [Rokotix Labs](https://rokotix.com)
