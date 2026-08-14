# Contributing to Farhold OS

Thanks for considering a contribution — this started as a one-GM
passion project extracted from a real campaign, so there are rough
edges. Here's how to work with the codebase without tripping on them.

## Before you start

- **Check the issue tracker first.** Issues tagged `good first issue`
  are scoped specifically to be approachable — genericized examples
  (dashboard, encounter generator) are the best entry point if you're
  new to the codebase.
- **Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).** It's not
  optional — the three-tier config system, the state-sync race-condition
  pattern, and the GM/player key-resolution rule are the things that
  are easy to accidentally break if you don't know they're there.
- **For anything bigger than a small fix**, open an issue to discuss
  the approach before writing code. Saves everyone a rewrite.

## The core rule: no campaign content in the engine

This repo's entire reason for existing separately from the campaign it
was extracted from is that the engine has **zero** hardcoded campaign
data — no character names, no lore, no faction names baked into
`server/` or `html/`. Every PR that adds a new feature should follow
the same pattern already in place:

- Campaign-specific values come from `window.FarholdConfig` (client) or
  the `CAMPAIGN_NARRATIVE` / `CAMPAIGN_CONFIG` loaders (server) — see
  `docs/ARCHITECTURE.md` for which tier to use.
- If your feature needs a new campaign-specific value, add it to the
  relevant config loader's demo fallback too, so the app still boots
  cleanly on a fresh clone with no campaign configured.
- `examples/demo-campaign/combat.html` is the reference implementation
  of this pattern — when in doubt, match its shape.

## Before opening a PR

Run these two checks locally — the same ones CI runs, so catching
issues here saves a round-trip:

```bash
# Syntax-check every .js file and every inline <script> in .html
find . -name "*.js" -not -path "*/node_modules/*" -exec node --check {} \;

# Secret/branding audit — should come back clean (aside from the two
# documented false positives, see tools/README.md)
python3 tools/audit_repo.py .
```

If you're touching `server.js` or adding a new API route, also check
`nginx.conf` — new `/rpos/...` or top-level routes need an explicit
entry in the `location` allowlist regex or they'll silently 403/404 in
any deployment using this repo's reference nginx config.

## Code style

The codebase doesn't enforce a strict style (no linter config shipped
yet) — match the surrounding file's conventions (quote style,
semicolon usage, `var` vs `const` — both appear depending on which
module you're in, historically). Prioritize consistency with the
immediate file over a global rule.

## Commit messages

No strict format required — a clear one-line summary of *what changed*
and *why* is enough. Reference the issue number if there is one
(`Fixes #12`).

## Reporting bugs

Open an issue with: what you expected, what happened instead, and
enough to reproduce it (which page/route, browser console errors if
any). If it's a security issue (token exposure, auth bypass, etc.),
see [`SECURITY.md`](SECURITY.md) instead — don't open a public issue
for those.
