#!/usr/bin/env python3
"""
audit_repo.py — Pre-publication audit for Farhold OS

Scans a source tree for anything that should NOT end up on a public
GitHub repo: hardcoded secrets, private IPs, local filesystem paths,
and campaign-specific naming that should be genericized before the
engine is published separately from the campaign content.

Usage:
    python3 audit_repo.py /path/to/your/repo
    python3 audit_repo.py /path/to/your/repo --fix-suggestions

Exit code is non-zero if any HIGH severity finding is present, so this
can be dropped into a CI step or a pre-push git hook later if wanted.
"""

import argparse
import os
import re
import sys
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Rules
# ---------------------------------------------------------------------------
# severity: HIGH = must fix before any public push (secrets, real IPs)
#           MED  = should genericize (local paths, project-specific tokens)
#           LOW  = naming/branding cleanup, not a leak, just polish

@dataclass
class Rule:
    name: str
    pattern: re.Pattern
    severity: str
    hint: str


RULES = [
    Rule(
        "Anthropic API key",
        re.compile(r"sk-ant-[a-zA-Z0-9\-_]{20,}"),
        "HIGH",
        "Move to environment variable (ANTHROPIC_API_KEY), never commit the literal key.",
    ),
    Rule(
        "OpenAI / Whisper API key",
        re.compile(r"sk-[a-zA-Z0-9]{32,}"),
        "HIGH",
        "Move to environment variable (OPENAI_API_KEY).",
    ),
    Rule(
        "Generic 'API_KEY ='/':' assignment with literal value",
        re.compile(r"(api[_-]?key|token|secret)\s*[:=]\s*[\"'][A-Za-z0-9_\-]{12,}[\"']", re.IGNORECASE),
        "HIGH",
        "Looks like a hardcoded credential — confirm and move to .env.",
    ),
    Rule(
        "Hardcoded GM/admin token",
        re.compile(r"MJ-RPOS-OMEGA-7-2026|OMEGA-7-2026"),
        "HIGH",
        "Replace with a token generated at install time (see .env.example pattern).",
    ),
    Rule(
        "Tailscale / private IP literal",
        re.compile(r"\b100\.101\.62\.78\b|\b100\.\d{1,3}\.\d{1,3}\.\d{1,3}\b"),
        "HIGH",
        "Replace with ${HOST} / config value — Tailscale IPs are still personally identifying infra.",
    ),
    Rule(
        "Synology absolute path",
        re.compile(r"/volume1/docker/[A-Za-z0-9_\-/]+"),
        "MED",
        "Replace with ${DATA_PATH} or similar env-driven path.",
    ),
    Rule(
        "Campaign-specific branding (VK7 / Valkyrie / Echo-7 / TCA)",
        re.compile(r"\bVK7\w*\b|\bValkyrie\b|\bEcho-?7\b|\bEcho-?9\b|\bTCA\b|\bCasarii\b|\bMalkus\b", re.IGNORECASE),
        "LOW",
        "Fine to keep in the campaign-content package; should NOT appear inside the generic engine code (server/, client/).",
    ),
    Rule(
        "Discord bot token pattern",
        re.compile(r"[MN][a-zA-Z\d]{23}\.[a-zA-Z\d\-_]{6}\.[a-zA-Z\d\-_]{27,}"),
        "HIGH",
        "Discord bot token — rotate immediately if this was ever committed, then move to .env.",
    ),
]

# Directories we never want to walk into
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build"}

# File extensions worth scanning (text/code only)
SCAN_EXTS = {".js", ".ts", ".jsx", ".tsx", ".py", ".json", ".html", ".env",
             ".yml", ".yaml", ".md", ".sh", ".conf", ".txt"}


@dataclass
class Finding:
    rule: Rule
    filepath: str
    line_no: int
    line_text: str


def scan_file(path: str) -> list:
    findings = []
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            for line_no, line in enumerate(f, start=1):
                for rule in RULES:
                    if rule.pattern.search(line):
                        findings.append(Finding(rule, path, line_no, line.strip()[:140]))
    except (OSError, UnicodeDecodeError):
        pass
    return findings


def scan_tree(root: str) -> list:
    all_findings = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fname in filenames:
            ext = os.path.splitext(fname)[1]
            if ext in SCAN_EXTS or fname == ".env":
                fpath = os.path.join(dirpath, fname)
                all_findings.extend(scan_file(fpath))
    return all_findings


def print_report(findings: list, root: str):
    if not findings:
        print("✅ Nothing flagged. Still eyeball .env, docker-compose.yml, and git history manually.")
        return

    by_severity = {"HIGH": [], "MED": [], "LOW": []}
    for f in findings:
        by_severity[f.rule.severity].append(f)

    order = ["HIGH", "MED", "LOW"]
    icons = {"HIGH": "🔴", "MED": "🟡", "LOW": "🔵"}

    for sev in order:
        items = by_severity[sev]
        if not items:
            continue
        print(f"\n{icons[sev]} {sev} ({len(items)} finding{'s' if len(items) != 1 else ''})")
        print("-" * 70)
        seen_rules = {}
        for f in items:
            seen_rules.setdefault(f.rule.name, []).append(f)

        for rule_name, occurrences in seen_rules.items():
            print(f"\n  [{rule_name}] — {occurrences[0].rule.hint}")
            for occ in occurrences[:10]:
                rel = os.path.relpath(occ.filepath, root)
                print(f"    {rel}:{occ.line_no}  {occ.line_text}")
            if len(occurrences) > 10:
                print(f"    ... and {len(occurrences) - 10} more occurrence(s)")

    print("\n" + "=" * 70)
    high = len(by_severity["HIGH"])
    med = len(by_severity["MED"])
    low = len(by_severity["LOW"])
    print(f"Summary: {high} HIGH · {med} MED · {low} LOW")
    if high:
        print("🔴 Fix all HIGH findings before pushing anything public.")
    if low:
        print("🔵 LOW findings are expected inside your campaign-content package,")
        print("   but should be absent from server/ and client/ (the generic engine).")


def main():
    parser = argparse.ArgumentParser(description="Pre-publication audit for Farhold OS")
    parser.add_argument("path", help="Path to the repo/folder to scan")
    args = parser.parse_args()

    root = os.path.abspath(args.path)
    if not os.path.isdir(root):
        print(f"Not a directory: {root}", file=sys.stderr)
        sys.exit(2)

    print(f"Scanning {root} ...")
    findings = scan_tree(root)
    print_report(findings, root)

    if any(f.rule.severity == "HIGH" for f in findings):
        sys.exit(1)
    sys.exit(0)


if __name__ == "__main__":
    main()
