# Issues to create on GitHub

I can't create GitHub Issues directly (no API access to your account) —
copy/paste each block below into "New Issue" on the repo. Delete this
file once they're created; it's not meant to live in the repo long-term.

---

## Issue 1

**Title:** Genericized dashboard example

**Labels:** `good first issue`, `enhancement`

**Body:**
```
The engine ships with one worked example (`examples/demo-campaign/combat.html`)
but no dashboard — the thing most tables actually open first each session.

Goal: a generic campaign dashboard following the same config-driven
pattern as the combat tracker example — session/chapter counters, group
funds, a moral/status tracker, quick links out to other tools — reading
everything from `window.FarholdConfig` / the campaign JSON files, no
hardcoded roster or lore.

See `docs/ARCHITECTURE.md` for the three-tier config pattern to follow,
and `examples/demo-campaign/combat.html` for a concrete reference of
what "config-driven" looks like in this codebase.
```

---

## Issue 2

**Title:** Genericized encounter generator example

**Labels:** `good first issue`, `enhancement`

**Body:**
```
Same idea as #1 (genericized dashboard) but for a quick NPC/encounter
roll tool — stat block generation, a notes field, and a "project to
players" button using the existing scene/projection state key.

Should follow the same config-driven pattern: no campaign-specific
presets hardcoded, everything sourced from the campaign config files
documented in docs/ARCHITECTURE.md.
```

---

## Issue 3

**Title:** Per-character direct dossier access from player character sheets

**Labels:** `enhancement`

**Body:**
```
Player character sheet pages don't currently have a direct link into
their own RPOS dossier (mail/chat/notifications). pj_rpos_widget.js
already handles the unread-badge + "open RPOS" button pattern — this
issue is about making sure that pattern is documented/exampled clearly
enough that anyone adding a new player-facing page can wire it up
without re-deriving the token-lookup logic from scratch.
```

---

## Issue 4

**Title:** Adventure manager: focus/archive/edit tooling for multi-adventure campaigns

**Labels:** `enhancement`

**Body:**
```
For campaigns that span multiple discrete adventures/arcs (not just one
long continuous story), it'd help to have GM tooling to mark which
adventure is currently "in focus" (affects which mission-scoped state
keys are active — see the campagne_*/m_<mission>_* key-naming split in
docs/ARCHITECTURE.md), archive a completed adventure, and view/edit the
adventure manifest directly rather than by hand-editing JSON.
```

---

## Issue 5

**Title:** Optional Obsidian/vault export module

**Labels:** `enhancement`, `help wanted`

**Body:**
```
The engine this repo was extracted from originally generated Obsidian-
vault markdown files (campaign trackers, PC sheets, session logs) and
synced them via Nextcloud/WebDAV. That subsystem was intentionally
removed from the core engine — see the "What was intentionally removed"
section of docs/ARCHITECTURE.md — because it was tightly coupled to one
GM's specific note-taking workflow, not a generic engine feature.

If you use Obsidian for campaign notes and want this back, a clean
re-implementation as an *optional* module (not wired into core state
sync) would be a welcome contribution. Look at git history / the
ARCHITECTURE.md notes for what the original routes looked like
(`/obsidian/sync`, `/obsidian/combat`, etc.) as a reference for the
shape of the problem — not to copy verbatim, since that version was
deeply campaign-specific.
```
