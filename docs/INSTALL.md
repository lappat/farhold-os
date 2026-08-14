# Installation — Farhold OS

This guide walks through deploying Farhold OS from scratch on a self-hosted
Docker environment (tested on Synology + Dockge, but any Docker host works).

## Prerequisites

- Docker + Docker Compose (or [Dockge](https://github.com/louislam/dockge) for a GUI)
- Nginx (or another reverse proxy) in front of the containers
- Node.js 18+ (only needed if you want to run scripts outside Docker)
- An [Anthropic API key](https://console.anthropic.com) if you want AI-driven NPC replies (optional — the app runs fine without it, NPCs just won't auto-reply)

## 1. Clone the repo

```bash
git clone https://github.com/yourname/farhold-os.git
cd farhold-os
```

## 2. Create your campaign config

Farhold OS ships with **zero campaign content** — no player characters, no
lore, no factions. Before first run, create two config files that describe
your own campaign.

### 2a. Server-side narrative config — `/data/campaign_narrative.json`

Used by `server/server.js` for the moral tracker, session export, AI NPC
prompts, and player token bootstrap.

```json
{
  "pjIds": ["alice", "bob", "corin"],
  "pjRoster": {
    "alice": { "nom": "Alice", "role": "Pilot", "arc": "Short description of their personal arc." },
    "bob":   { "nom": "Bob",   "role": "Engineer", "arc": "..." },
    "corin": { "nom": "Corin", "role": "Medic", "arc": "..." }
  },
  "factions": [
    { "id": "faction-a", "name": "Faction A" }
  ],
  "revelations": [
    { "id": "r01", "text": "First plot revelation (spoiler-safe, only shown to the GM)", "ch": "Ch.1" }
  ],
  "settingBlurb": "a space opera campaign set in a fractured stellar empire (Mongoose Traveller 2e or equivalent)",
  "confidant": {
    "name": "",
    "systemPrompt": ""
  }
}
```

All keys are optional — anything you omit falls back to a small demo
roster, so the app still boots for a quick look before you've written your
own content.

### 2b. RPOS messaging config — `/data/campaign_config.json`

Used by `server/rpos_routes.js` for player access tokens and NPC portraits.

```json
{
  "pjTokens": {
    "a1b2c3d4e5f6": { "id": "alice", "name": "Alice", "email": "alice@ship.iiss", "is_mj": false },
    "b2c3d4e5f6a1": { "id": "bob",   "name": "Bob",   "email": "bob@ship.iiss",   "is_mj": false },
    "MJ-YOUR-OWN-TOKEN-HERE": { "id": "mj", "name": "GM", "email": "mj@campaign.local", "is_mj": true }
  },
  "npcPortraits": {
    "Some NPC Name": "npc-portrait-slug"
  },
  "settingBlurb": "same idea as above — used when the AI bootstraps a new NPC persona"
}
```

Generate real tokens with `openssl rand -hex 6` (12 hex characters each).
These aren't cryptographic secrets — they're shared with players via a
direct link (Discord DM, etc.) — but they should still be unique per
player and never reused across campaigns.

### 2c. Client-side RPOS config — one `<script>` block per page

Every page that loads `rpos-core.js` (chat, mail, the PJ widget) needs
`window.FarholdConfig` defined **before** that script tag. See
`html/rpos/farhold-rpos-config.example.html` for the full template —
copy its `<script>` block into a shared partial included at the top of
every page's `<head>`, then fill in your own roster:

```html
<script>
  window.FarholdConfig = {
    pjRoster: { /* same shape as pjRoster above, but per-player color too */ },
    hiddenPjIds: [],   // PC ids hidden from other players until a reveal
    pjTokens: { /* mirror the tokens from campaign_config.json */ }
  };
</script>
<script src="/rpos/js/rpos-core.js"></script>
```

Keep the token values in `campaign_config.json` (server) and
`window.FarholdConfig.pjTokens` (client) **in sync** — they're the same
tokens, just needed in two places.

## 3. Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | No | Enables AI NPC replies and persona bootstrap. Without it, NPCs simply don't auto-reply. |
| `CAMPAIGN_NAME` | No | Shown in session exports and PDF recaps. Defaults to "Untitled Campaign". |
| `CAMPAIGN_SETTING` | No | Same, defaults to "Custom setting". |
| `DATA_PATH` | Yes | Where `/data` is mounted on the host — see Docker Compose below. |
| `HTTP_PORT` | No | Host port nginx listens on. Defaults to `8765`. |
| `PDF_LIBRARY_PATH` | No | Local folder of PDFs served read-only at `/pdf/`. Leave unset to skip. |

## 4. Docker Compose / Dockge

This repo ships a ready-to-use [`docker-compose.yml`](../docker-compose.yml) at the root — two services, `farhold-api` (Node/Express) and `nginx` (static files + reverse proxy), wired together on Docker's internal network.

```bash
cp .env.example .env
# edit .env — at minimum, set DATA_PATH to a folder on your host
docker compose up -d
```

Key points about the compose file:
- `farhold-api` is **not** exposed to the host directly — only `nginx` is (on `HTTP_PORT`, default `8765`). All API traffic goes through the reverse proxy, matching `nginx.conf`'s `proxy_pass http://farhold-api:3000`.
- `DATA_PATH` (from `.env`) is bind-mounted to `/data` inside `farhold-api` — this is where `campaign_config.json`, `campaign_narrative.json`, and all runtime state/mail/chat/notes files live. Create this folder before first run; it's gitignored on purpose (see `.gitignore`).
- `PDF_LIBRARY_PATH` is optional — leave it unset in `.env` and the compose file falls back to an empty placeholder folder so the stack still starts cleanly.

For **Dockge** specifically: import `docker-compose.yml` as a new stack, or paste its contents into a new stack — Dockge speaks plain Docker Compose syntax natively.

**Important — nginx allowlist:** if you add any new `/rpos/...` or top-level API route, you must add it to the nginx `location` regex allowlist in `nginx.conf` or it will silently return 403/404. See the comment block above each `location ~ ^/...` block in that file.

## 5. First run

1. Start the stack (`docker compose up -d` or Deploy in Dockge)
2. Check `curl http://<your-host>:8765/health` — should return `{"ok":true,...}`
3. Open `/rpos/login.html?t=<one-of-your-tokens>` to confirm a player can log in
4. Open `/mj/` and confirm the GM hub loads with your roster, not the demo one

If you see the demo roster (Alice, Bob, Corin) instead of your own
players, double-check `/data/campaign_narrative.json` and
`/data/campaign_config.json` exist and are valid JSON — the server logs
a warning (`console.warn`) and falls back to the demo set on any parse
error, so check your container logs first.

## 6. Back up your data

Everything that makes your campaign *yours* — the roster, chat history,
mail, Antinet notes, session state — lives in the `DATA_PATH` folder you
set in `.env`. None of it is in this git repo (it's gitignored on
purpose, see `.gitignore`), which means **git gives you zero protection
against losing it**.

Back up that folder like you would any other irreplaceable data:

- A simple cron job (or a Synology/DSM scheduled task) running
  `tar czf backup-$(date +%F).tar.gz $DATA_PATH` on a schedule is enough
  for most home setups
- Keep at least one copy off the same physical machine — a NAS backup
  that only lives on the NAS doesn't protect against drive failure
- Test the restore once, before you need it for real. A backup you've
  never restored from is a hope, not a backup.

There's no built-in backup tooling in this repo (yet — see the roadmap)
so this part is on you.

## 7. Optional: Antinet seed content

`server/antinet_seed_data.js` ships with a small generic example (a demo
PC, an example faction, an example NPC and mission thread) so the
Antinet module isn't empty on first launch. Replace its `SEED_DATA`
array with your own campaign notes, or just start writing notes directly
in the Antinet UI — the seed only runs once and never overwrites
existing notes.
