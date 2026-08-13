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
| `DATA_PATH` | Recommended | Where `/data` is mounted on the host — see Docker Compose below. |

## 4. Docker Compose / Dockge

```yaml
services:
  farhold-api:
    image: node:20-slim
    working_dir: /app
    volumes:
      - ./server:/app
      - ${DATA_PATH}:/data
    command: sh -c "npm install --omit=dev && node server.js"
    environment:
      - ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}
      - CAMPAIGN_NAME=${CAMPAIGN_NAME}
      - CAMPAIGN_SETTING=${CAMPAIGN_SETTING}
    restart: unless-stopped
```

Point nginx at the container's port 3000 for the API, and serve the
`html/` folder as static files. See `nginx.conf` in this repo for a
working reference config (auth zones, proxy routes, PDF library mount).

**Important — nginx allowlist:** if you add any new `/rpos/...` API
route, you must add it to the nginx `location` regex allowlist or it
will silently return 403/404. See the comment block at the top of
`nginx.conf`.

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

## 6. Optional: Antinet seed content

`server/antinet_seed_data.js` ships with a small generic example (a demo
PC, an example faction, an example NPC and mission thread) so the
Antinet module isn't empty on first launch. Replace its `SEED_DATA`
array with your own campaign notes, or just start writing notes directly
in the Antinet UI — the seed only runs once and never overwrites
existing notes.
