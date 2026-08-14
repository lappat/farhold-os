#!/usr/bin/env python3
"""
inventory_repo.py — Full file inventory for Farhold OS repo planning

Walks a directory tree and lists every file with its size and a rough
"engine vs campaign-content" guess based on filename/path keywords, so
you can review it in one pass and correct/complete the manifest instead
of relying on memory.

This does NOT read file contents for secrets (see audit_repo.py for that) —
it's purely a structural map: what exists, where, how big, and a first
guess at which bucket it belongs to.

Usage:
    python3 inventory_repo.py /path/to/scan
"""

import argparse
import os
import re
import sys

SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build"}

# Keywords that suggest this file is campaign-content (lore/story specific)
# rather than generic engine code. Case-insensitive.
CONTENT_KEYWORDS = re.compile(
    r"vk7|valkyrie|echo.?7|echo.?9|tca|casarii|malkus|kael|lorian|taro|nemin|"
    r"district.?268|aac|nexus.?dynamics|gamma.?procedure|sister.?protocol|av.?02",
    re.IGNORECASE,
)

# Keywords that suggest this is clearly generic engine/infra code
ENGINE_KEYWORDS = re.compile(
    r"rpos|sync|antinet|kenku|validate|chat|mail|widget|overlay|notify|"
    r"server|route|api|config|docker|nginx",
    re.IGNORECASE,
)


def human_size(n: int) -> str:
    for unit in ["B", "KB", "MB", "GB"]:
        if n < 1024:
            return f"{n:.0f}{unit}" if unit == "B" else f"{n:.1f}{unit}"
        n /= 1024
    return f"{n:.1f}TB"


def classify(path: str) -> str:
    has_content = bool(CONTENT_KEYWORDS.search(path))
    has_engine = bool(ENGINE_KEYWORDS.search(path))
    if has_content and has_engine:
        return "⚠️  MIXED"
    if has_content:
        return "❌ CONTENT"
    if has_engine:
        return "✅ ENGINE"
    return "?  UNKNOWN"


def main():
    parser = argparse.ArgumentParser(description="Full file inventory for repo planning")
    parser.add_argument("path", help="Path to scan")
    parser.add_argument("--sort", choices=["path", "class", "size"], default="class",
                         help="Sort order (default: class — groups ENGINE/CONTENT/MIXED/UNKNOWN together)")
    args = parser.parse_args()

    root = os.path.abspath(args.path)
    if not os.path.isdir(root):
        print(f"Not a directory: {root}", file=sys.stderr)
        sys.exit(2)

    rows = []
    total_size = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fname in filenames:
            fpath = os.path.join(dirpath, fname)
            rel = os.path.relpath(fpath, root)
            try:
                size = os.path.getsize(fpath)
            except OSError:
                size = 0
            total_size += size
            rows.append((rel, size, classify(rel)))

    class_order = {"✅ ENGINE": 0, "⚠️  MIXED": 1, "❌ CONTENT": 2, "?  UNKNOWN": 3}

    if args.sort == "path":
        rows.sort(key=lambda r: r[0])
    elif args.sort == "size":
        rows.sort(key=lambda r: -r[1])
    else:
        rows.sort(key=lambda r: (class_order[r[2]], r[0]))

    print(f"Inventory of {root}")
    print(f"Total: {len(rows)} files, {human_size(total_size)}")
    print("=" * 90)

    counts = {"✅ ENGINE": 0, "⚠️  MIXED": 0, "❌ CONTENT": 0, "?  UNKNOWN": 0}
    current_class = None
    for rel, size, cls in rows:
        if args.sort == "class" and cls != current_class:
            current_class = cls
            print(f"\n--- {cls} ---")
        counts[cls] += 1
        print(f"{cls}  {human_size(size):>8}  {rel}")

    print("\n" + "=" * 90)
    print("Summary by category:")
    for cls, n in counts.items():
        print(f"  {cls}: {n} file(s)")
    print("\nNote: this is a first guess based on filename keywords only.")
    print("Review '?  UNKNOWN' and '⚠️  MIXED' rows manually — those are the")
    print("ones most likely to need a human decision (or a peek inside the file).")


if __name__ == "__main__":
    main()
