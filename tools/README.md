# tools/

Utility scripts used to prepare and validate this repo before every
public push. They're read-only / reporting tools — none of them modify
your code, they just tell you what to check.

## `audit_repo.py`

Scans for hardcoded secrets, private IPs, local filesystem paths, and
leftover campaign-specific branding. Run this before every commit that
touches `server/` or `html/`.

```bash
python3 tools/audit_repo.py .
```

Exits non-zero if any HIGH-severity finding is present — safe to wire
into CI or a pre-push git hook (see `.github/workflows/ci.yml` for the
syntax-check equivalent; this one isn't wired into CI by default since
some findings need human judgment).

**Known false positives when auditing this repo itself:** running
`audit_repo.py` against this repo will flag its own detection patterns
(the literal strings it searches for, like `MJ-RPOS-OMEGA-7-2026` or
the campaign-keyword list) as if they were real findings — that's just
the tool matching its own source code. Same for the `REPLACE_ME_MJ_TOKEN`
placeholder in `html/rpos/farhold-rpos-config.example.html`. Both are
expected and safe to ignore.

## `inventory_repo.py`

Full file listing with a rough engine-vs-content classification, based
on filename keywords. Useful when onboarding a new file into the repo,
or auditing what's actually in a folder before deciding what to keep
public vs. gitignore.

```bash
python3 tools/inventory_repo.py .
```

## `find_obsidian_calls.py`

A one-off tool from when the Obsidian/vault export subsystem was
removed from this engine — scans for any remaining call to a route that
no longer exists. Kept here as a template: if you ever remove another
subsystem's routes from `server.js`, copy this script's pattern (edit
`DEAD_ROUTES`) to find every orphaned caller across your `html/` tree
before you ship the removal.

```bash
python3 tools/find_obsidian_calls.py html/
```
