# Architecture — Farhold OS

This document covers the patterns that matter for anyone modifying the
engine — mostly things that were debugged the hard way and are easy to
silently break if you don't know they're there.

## Overview

Farhold OS is three loosely-coupled pieces sharing one Express server:

- **State sync** (`server.js`) — a generic key/value store (`/data/state.json`)
  used by dashboards, trackers, and any client-side module that needs
  shared, persisted state across GM and player sessions.
- **RPOS** (`rpos_routes.js`, `rpos_chat.js`, `html/rpos/*`) — in-fiction
  messaging: mail, chat, AI-driven NPC replies, GM approval console.
- **Antinet** (`antinet_routes.js`) — a Zettelkasten-style linked-notes
  module (CRUD, backlinks, graph view) for campaign lore.

All three read from campaign-specific config files kept outside this
repo (see `.gitignore` and `docs/INSTALL.md`) — the engine itself ships
with zero campaign content.

## The three-tier config system

This came out of extracting a real campaign's content from the engine,
and it's worth understanding before adding a new campaign-specific
value anywhere:

| Tier | File | Loaded by | Used for |
|---|---|---|---|
| Server narrative | `/data/campaign_narrative.json` → `CAMPAIGN_NARRATIVE` | `server.js` | PC roster, factions, revelations, AI prompt setting blurb |
| Server messaging | `/data/campaign_config.json` → `CAMPAIGN_CONFIG` | `rpos_routes.js` | PJ access tokens, NPC portrait mapping |
| Client | inline `<script>` → `window.FarholdConfig` | `rpos-core.js` and friends | PC roster (display), hidden PC ids, tokens (mirrored from server config) |

These are intentionally separate files rather than one mega-config:
`server.js` and `rpos_routes.js` are independent modules with different
concerns, and the client config has to be synchronous (no `fetch()`)
because several RPOS modules read it at parse time, before any network
request could resolve. If you're adding a new campaign-specific value,
put it in the tier that already loads at the right time for your use
case rather than inventing a fourth loader.

Every loader follows the same shape: try to read the real file, fall
back to a small demo dataset with a `console.warn` if it's missing or
invalid. This means the app always boots, even on a fresh clone with no
campaign configured yet — you get the demo roster instead of a crash.

## State sync — key patterns

### Race condition: always reload before saving

`server.js` exposes `GET/POST /state/:key`. The POST handler uses
`enqueueSave()` — a promise queue — specifically because two clients
(GM console + a player page) can post to the same key close together.
**Never** write a new save path that reads `state` into a local
variable, mutates it, and writes it back without going through the
queue — that's a classic read-modify-write race that silently drops
whichever write lost the race.

### Key naming and the mission/campaign split

You'll see two key prefixes throughout the codebase:

- `campagne_*` — data that spans the whole campaign (funds, banking, ship
  systems, PJ sheets)
- `m_<something>_*` — data specific to the *current mission/arc* (combat
  state, current scene, session timers)

This split exists so a GM running a multi-arc campaign can reset
mission-scoped state between arcs without touching campaign-wide data
like group funds or PC sheets. If you add a new state key, decide which
bucket it belongs in before naming it.

### GM vs. player key resolution

Pages that need mission-scoped state use a key-resolution helper
(historically `VK7Mission`, renamed `FarholdMission` in this repo) to
compute the actual storage key. **Every page that reads or writes
mission-scoped state must load this helper and go through it** — a page
that resolves its own key independently will silently read/write a
*different* server location than every other page, and GM content will
appear to just not sync. This was the single most common bug during
development; if something "isn't syncing," check this first.

## RPOS — messaging

### Token auth

Players authenticate via a bearer-ish token in the `X-RPOS-Token` header
(or `?token=` query param as a fallback for simple links). Tokens map to
`{ id, name, email, is_mj }` via `CAMPAIGN_CONFIG.pjTokens`. There's no
password — the token *is* the credential, shared via a private link.
This is intentionally low-friction for a home game, not meant to
withstand a real attacker; don't reuse these tokens for anything
sensitive.

### Hidden PCs

A PC can be hidden from *other players'* chat/mail recipient lists
(e.g. a secret character revealed later) via
`window.FarholdConfig.hiddenPjIds` (client) — the GM always sees
everyone regardless. This is a display-layer filter only: the hidden
PC's token stays fully functional the whole time.

### AI NPC replies

Two independent AI touchpoints, both gated on `ANTHROPIC_API_KEY` being
set:

- **Persona bootstrap** (`bootstrapPersona()` in `rpos_routes.js`) —
  generates a new NPC's persona (system prompt, tone, email) on first
  contact, seeded by `CAMPAIGN_CONFIG.settingBlurb`.
- **Confidant whispers** (`/confidence/send` in `server.js`) — a
  recurring narrative device where a configured NPC/entity sends a
  player a private, atmospheric message. Configured via
  `CAMPAIGN_NARRATIVE.confidant` (name + system prompt); if unset, falls
  back to a neutral narrator persona instead of failing.

Neither touchpoint is required — the app works fully with manual GM
impersonation if you never set `ANTHROPIC_API_KEY`.

## Antinet

Straightforward CRUD + backlink resolution (`server/antinet_routes.js`,
`applySeed()` in `antinet_seed_data.js`). Notes link to each other via
`[[Title]]` wiki-link syntax, resolved by exact case-insensitive title
match. The seed data is idempotent by title — safe to re-run, never
overwrites an existing note.

## Deployment gotchas worth knowing

- **Nginx allowlist**: every new `/rpos/...` route needs an explicit
  entry in the nginx `location` regex or it silently 403s/404s — see the
  comment block in `nginx.conf`.
- **`loadJsonFile`/`saveJsonFile`** (passed into `antinet_routes.js` and
  `rpos_routes.js` from `server.js`) expect **full absolute paths**
  (`/data/whatever.json`), not bare filenames.
- **UTF-8 / emoji corruption**: 4-byte emoji can get silently truncated
  to 2 bytes during copy-paste into source files, breaking string
  literals in ways that don't always throw at parse time. Run
  `node --check` after any manual edit that includes emoji.
- **Reserved JS globals**: avoid `var name`, `var event`, `var history`,
  `var location`, `var top`, `var parent`, `var length` — these shadow
  browser globals silently in non-strict scripts.

## What was intentionally removed from this repo

The original system this engine was extracted from also generated
Obsidian-vault markdown files (campaign trackers, PC sheets, trade
ledgers) and synced them via Nextcloud/WebDAV. That entire subsystem
(`vaultPath()`, the `gen*()` markdown generators, `/obsidian/*` routes,
the Nextcloud auto-scan) has been removed here — it was a
campaign-specific note-taking workflow, not a reusable engine feature.
If you want similar Obsidian export functionality, it's a reasonable
thing to rebuild as an optional module, but it isn't part of the core
state/RPOS/Antinet engine.
