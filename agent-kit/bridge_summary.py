#!/usr/bin/env python3
"""Fetch the War Room bridge summary (彙整包) into a local file.

設定方式（環境變數，不要把 token 寫進程式碼或提交到版控）：
  WAR_ROOM_URL    你的 War Room 網址，例如 https://muse-war-room.<你的子網域>.workers.dev
  WAR_ROOM_TOKEN  成員 token（在房間「設定 → 與會者與密鑰」建立）
  WAR_ROOM_OUT    輸出檔路徑（可選，預設 ./War_Room彙整包.md）

範例：
  WAR_ROOM_URL=https://muse-war-room.example.workers.dev \
  WAR_ROOM_TOKEN=<成員token> python3 agent-kit/bridge_summary.py

Token 值不會被印出。
"""
import os
import subprocess
import sys

BASE = os.environ.get("WAR_ROOM_URL", "").rstrip("/")
TOKEN = os.environ.get("WAR_ROOM_TOKEN", "")
OUT = os.environ.get("WAR_ROOM_OUT", "./War_Room彙整包.md")


def main() -> int:
    if not BASE:
        print("WAR_ROOM_URL 未設定", file=sys.stderr)
        return 1
    if not TOKEN:
        print("WAR_ROOM_TOKEN 未設定", file=sys.stderr)
        return 1
    out = subprocess.run(
        ["curl", "-s", "--fail", "--http1.1", "-A", "Mozilla/5.0",
         "-H", "Authorization: Bearer " + TOKEN,
         BASE + "/api/bridge/summary?room=main"],
        capture_output=True, text=True)
    if out.returncode != 0:
        print("fetch failed", file=sys.stderr)
        return 1
    parent = os.path.dirname(os.path.abspath(OUT))
    os.makedirs(parent, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(out.stdout)
    print(f"wrote {OUT} ({len(out.stdout)} chars)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
