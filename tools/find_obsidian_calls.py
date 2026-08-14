#!/usr/bin/env python3
"""
find_obsidian_calls.py — Post-cleanup check for orphaned Obsidian calls

After removing all /obsidian/* routes and the vault/Nextcloud subsystem
from server.js, this script scans the ENTIRE html/ tree (not just the
engine file list) for anything that still calls one of those now-dead
routes, or still references the vault/Obsidian system. Each hit is a
button or code path that will start silently failing (404) once the
trimmed server.js is deployed.

This is read-only — it only reports, never modifies anything.

Usage:
    python3 find_obsidian_calls.py /path/to/scan
"""

import argparse
import os
import re
import sys

SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build"}
SCAN_EXTS = {".js", ".html", ".css"}

# Routes that no longer exist on a cleaned-up server.js
DEAD_ROUTES = [
    "/obsidian/sync", "/obsidian/encounter", "/obsidian/combat",
    "/obsidian/session-log", "/obsidian/session", "/obsidian/journal",
    "/obsidian/pj", "/obsidian/status", "/notebook/export-obsidian",
]

PATTERNS = [
    ("Dead route call", re.compile("|".join(re.escape(r) for r in DEAD_ROUTES))),
    ("Obsidian/vault reference (button, label, comment, id)",
     re.compile(r"obsidian|vault(?!e)|nextcloud", re.IGNORECASE)),
]


def scan_file(path):
    hits = []
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line_no, line in enumerate(f, start=1):
                for label, pattern in PATTERNS:
                    if pattern.search(line):
                        hits.append((label, line_no, line.strip()[:140]))
                        break  # avoid double-counting the same line
    except OSError:
        pass
    return hits


def main():
    parser = argparse.ArgumentParser(description="Find orphaned Obsidian/vault calls after cleanup")
    parser.add_argument("path", help="Path to scan (e.g. your html/ folder or whole webroot)")
    args = parser.parse_args()

    root = os.path.abspath(args.path)
    if not os.path.isdir(root):
        print(f"Not a directory: {root}", file=sys.stderr)
        sys.exit(2)

    print(f"Scanning {root} for orphaned Obsidian/vault references...")
    print("=" * 80)

    total = 0
    files_with_hits = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fname in filenames:
            ext = os.path.splitext(fname)[1]
            if ext not in SCAN_EXTS:
                continue
            fpath = os.path.join(dirpath, fname)
            hits = scan_file(fpath)
            if hits:
                files_with_hits += 1
                rel = os.path.relpath(fpath, root)
                print(f"\n📄 {rel}  ({len(hits)} hit(s))")
                for label, line_no, text in hits[:15]:
                    total += 1
                    print(f"   L{line_no:<5} [{label}]  {text}")
                if len(hits) > 15:
                    print(f"   ... and {len(hits) - 15} more")

    print("\n" + "=" * 80)
    if total == 0:
        print("✅ Nothing found — no page calls a removed Obsidian route or")
        print("   references the vault/Obsidian system anymore.")
    else:
        print(f"Found {total} reference(s) across {files_with_hits} file(s).")
        print("Each 'Dead route call' hit is a button/code path that will 404")
        print("silently once the trimmed server.js is deployed — review and")
        print("either remove the UI element or restore the route if you still")
        print("need it for something.")


if __name__ == "__main__":
    main()
