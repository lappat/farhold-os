<div align="center">

# 🛰️ Farhold OS
### A real-time, self-hosted operating system for long-form tabletop RPG campaigns

*Live in-fiction chat · AI-driven NPCs · GM console · Shared campaign wiki · Ambient audio sync*

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)]()
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-green.svg)]()
[![Self-hosted](https://img.shields.io/badge/deploy-self--hosted-orange.svg)]()
[![Status](https://img.shields.io/badge/status-active--development-yellow.svg)]()

[Features](#-features) · [Screenshots](#-screenshots) · [Quick Start](#-quick-start) · [Architecture](#-architecture) · [Roadmap](#-roadmap)

</div>

---

## What is this?

Farhold OS is a browser-based companion app that runs *alongside* your tabletop session — not a replacement for your VTT, but a persistent, always-on layer for everything that happens **between** the dice rolls: in-character messages, NPC replies, shared lore, mission tracking, and ambient audio, all synced live between the GM and every player at the table.

It was built over a long-running Mongoose Traveller 2E campaign and battle-tested session after session. It's system-agnostic — nothing in the engine is Traveller-specific.

---

## ✨ Features

- **Real-time chat** — Player↔Player and Player↔NPC messaging with typing indicators, fully synced across devices
- **AI-driven NPCs** — NPCs can reply on their own (draft-for-review or full-auto mode), powered by an LLM with full thread context
- **GM console** — Approve, edit, or override any AI-generated reply before it reaches players; full manual impersonation mode always available
- **Shared campaign wiki** — Zettelkasten-style notes with backlinks and a graph view, editable by the GM, browsable by players
- **Live combat tracker** — Auto-initiative, HP/status tracking, synced projection to player screens
- **Ambient audio bridge** — Scene-based music/SFX triggers piped straight to Discord via Kenku FM
- **Self-hosted, zero cloud lock-in** — Runs on your own server (Docker/Dockge friendly); your campaign data never leaves your infrastructure
- **Mail system** — In-fiction correspondence between PCs, NPCs, and factions, with full history

---

## 📸 Screenshots

<div align="center">
<img src="docs/screenshots/gm-hub.png" width="800" alt="GM Hub dashboard"/>
<br><em>GM Hub — campaign dashboard with live status, quick actions, and system modules</em>
</div>

<br>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/chat.png" alt="In-fiction chat"/><br><em>Real-time in-fiction chat</em></td>
<td width="50%"><img src="docs/screenshots/npc-console.png" alt="NPC AI console"/><br><em>AI NPC draft/approval console</em></td>
</tr>
</table>

*(Add your own screenshots to `docs/screenshots/` — see the redacted example in this repo's history for a template that hides spoiler-sensitive dashboard widgets.)*

---

## 🚀 Quick Start

```bash
git clone https://github.com/yourname/farhold-os.git
cd farhold-os
cp .env.example .env        # fill in your API keys and data path
docker compose up -d
```

Before your first real session, create your own campaign config — see [`docs/INSTALL.md`](docs/INSTALL.md) for the full walkthrough (campaign roster, tokens, environment variables, Nginx setup, Dockge deployment).

---

## 🏗️ Architecture

The engine is built around a few core patterns worth knowing before you dig in:

- **Three-tier campaign config** — server narrative data, server messaging/tokens, and client display config are kept in separate files so the engine ships with zero campaign content and boots with a safe demo roster out of the box
- **State sync** — every write reloads server state first before saving, to avoid stale in-memory overwrites when GM and players act concurrently
- **Key resolution** — GM and player pages must resolve the same campaign storage key, or GM content silently becomes invisible to players

Full technical writeup, including the debugging lessons that shaped these patterns: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

---

## 📁 Repo structure

```
farhold-os/
├── server/           # Express API, sync engine, RPOS + Antinet modules
├── html/              # GM console, player pages, RPOS client, shared overlays
├── docs/              # Install guide, architecture notes
├── nginx.conf          # Reference reverse-proxy config
└── .gitignore
```

---

## 🗺️ Roadmap

- [ ] Per-character direct dossier access from player character sheets
- [ ] Adventure manager: focus/archive/edit tooling for multi-adventure campaigns
- [ ] Optional Obsidian/vault export module (removed from core — see `docs/ARCHITECTURE.md`)

---

## 🤝 Contributing

Issues and PRs welcome. This started as a one-GM passion project, so expect some rough edges — see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the patterns to follow before submitting changes.

## 📜 License

MIT — see [`LICENSE`](LICENSE)

---

<div align="center">
<sub>Built for a Mongoose Traveller 2E campaign, designed to work with any system.</sub>
</div>
