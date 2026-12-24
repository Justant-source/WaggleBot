#!/usr/bin/env python3
"""Give LLM containers a short-lived copy of the host Claude access token.

Containers mount their own config directory instead of the host ~/.claude.
The copy has no refresh token, so only the host CLI ever refreshes the login.
Run by claude-token-sync.timer / .path (systemd --user). Never prints tokens.

Install (WSL, needs lingering enabled):
  install -m700 claude-token-sync.py ~/.local/bin/
  install -m644 claude-token-sync.{service,timer,path} ~/.config/systemd/user/
  systemctl --user daemon-reload
  systemctl --user enable --now claude-token-sync.timer claude-token-sync.path
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time

HOME = os.path.expanduser("~")
SOURCE = os.path.join(HOME, ".claude", ".credentials.json")
DEST_ROOT = os.path.join(HOME, ".claude-svc")
DEST_NAMES = ("llm-worker", "asm-llm-bridge")
# The CLI refreshes only inside its last 5 minutes, so ping just inside that window.
REFRESH_BELOW_SECONDS = 240


def read_oauth() -> dict:
    with open(SOURCE, encoding="utf-8") as f:
        return json.load(f)["claudeAiOauth"]


def remaining(oauth: dict) -> float:
    return int(oauth.get("expiresAt") or 0) / 1000 - time.time()


def refresh_on_host() -> None:
    env = {k: v for k, v in os.environ.items() if k != "ANTHROPIC_API_KEY"}
    subprocess.run(
        [os.path.join(HOME, ".local", "bin", "claude"), "-p", "ping", "--model", "haiku"],
        cwd=DEST_ROOT, env=env, stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90, check=False,
    )


def write_copy(directory: str, payload: bytes) -> bool:
    os.makedirs(directory, mode=0o700, exist_ok=True)
    path = os.path.join(directory, ".credentials.json")
    # A container owns this directory: do not follow a link it may have planted.
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as f:
            if f.read(len(payload) + 1) == payload:
                return False
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(prefix=".credentials.", dir=directory)
    with os.fdopen(fd, "wb") as f:
        f.write(payload)
    os.replace(tmp, path)
    return True


def main() -> int:
    os.makedirs(DEST_ROOT, mode=0o700, exist_ok=True)
    oauth = read_oauth()
    if remaining(oauth) < REFRESH_BELOW_SECONDS:
        refresh_on_host()
        oauth = read_oauth()
    copy = {k: v for k, v in oauth.items() if not k.lower().startswith("refresh")}
    payload = json.dumps({"claudeAiOauth": copy}).encode()
    failed = 0
    for name in DEST_NAMES:
        try:
            if write_copy(os.path.join(DEST_ROOT, name), payload):
                print(f"updated {name}, token valid for {int(remaining(oauth))}s")
        except OSError as exc:
            print(f"failed {name}: {exc}", file=sys.stderr)
            failed = 1
    if remaining(oauth) <= 0:
        print("host token is expired and was not refreshed", file=sys.stderr)
        return 1
    return failed


if __name__ == "__main__":
    raise SystemExit(main())
