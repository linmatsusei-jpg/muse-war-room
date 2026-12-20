#!/usr/bin/env python3
"""Zero-token idle watcher for Meta Muse Secure VM.

Polls the Cloudflare War Room /api/poll endpoint using Python 3 stdlib only.
Stays completely silent (0 LLM tokens) when should_wake is False.
Persists seen cursor ONLY AFTER wake delivery succeeds so crashes never drop turns.
"""

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request



class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse redirects so the Authorization header can never be carried
    to a different host by a 3xx response."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirectHandler())

def load_state(path: str) -> dict:
    if not os.path.exists(path):
        return {"last_msg_id": 0, "last_wake_key": None}
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"last_msg_id": 0, "last_wake_key": None}


def save_state(path: str, data: dict) -> None:
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def http_json(base_url: str, token: str, method: str, path: str, payload=None):
    url = f"{base_url.rstrip('/')}{path}"
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "User-Agent": "MuseWarRoomWatcher/1.0",
    }
    if data is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with _OPENER.open(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def run_simulated_agent(base_url: str, token: str, poll_data: dict) -> None:
    """Built-in demo responder for local testing without live Muse VMs."""
    agent = poll_data["agent"]
    reason = poll_data["wake_reason"]
    room = poll_data["room"]
    context = poll_data.get("recent_context", [])
    latest_text = context[-1]["content"] if context else ""
    turns = room["ai_turns_used"]

    http_json(base_url, token, "POST", "/api/agent/state", {"state": "thinking"})
    time.sleep(0.7)

    if reason == "your_turn_to_discuss":
        if agent == "muse_a":
            if turns == 0:
                http_json(
                    base_url,
                    token,
                    "POST",
                    "/api/messages",
                    {
                        "content": (
                            f"收到議題，我先拆一個初步方向：\n"
                            f"- 我（{room['agents']['muse_a']['name']}）負責整體架構設計與最終彙整。\n"
                            f"- 建議 @{room['agents']['muse_b']['name']} 負責風險盤點、邊界驗證與反向挑錯。\n\n"
                            f"@{room['agents']['muse_b']['name']} 你看這組分工有沒有漏掉什麼風險？"
                        ),
                        "kind": "chat",
                        "target": "muse_b",
                    },
                )
            else:
                http_json(
                    base_url,
                    token,
                    "POST",
                    "/api/messages",
                    {
                        "content": "同意你補充的邊界條件，我已經把兩項分工草案建立在右側看板，請監督者確認後即可平行開工。",
                        "kind": "proposal",
                        "target": "supervisor",
                        "ready_for_confirm": True,
                        "proposed_tasks": [
                            {
                                "title": "主架構設計與整合方案",
                                "description": f"針對「{room['topic'][:40] or latest_text[:40]}」完成核心架構與實作步驟。",
                                "assignee": "muse_a",
                                "reviewer": "muse_b",
                                "deliverable": "架構圖 + 執行步驟清單",
                            },
                            {
                                "title": "風險盤點與邊界條件核對",
                                "description": "檢查費用門檻、權限邊界、失敗回退方案並提出反證。",
                                "assignee": "muse_b",
                                "reviewer": "muse_a",
                                "deliverable": "風險檢查表 + 建議補救措施",
                            },
                        ],
                    },
                )
        else:
            http_json(
                base_url,
                token,
                "POST",
                "/api/messages",
                {
                    "content": (
                        f"@{room['agents']['muse_a']['name']} 方向合理，但我補充兩個邊界：\n"
                        f"1. 要明確標出免費額度與超量煞車條件。\n"
                        f"2. 敏感操作仍維持原生審批，不放在聊天室自動放行。\n\n"
                        f"若沒問題，請把兩項分工寫進草案交給監督者拍板。"
                    ),
                    "kind": "chat",
                    "target": "muse_a",
                },
            )
    elif reason == "assigned_tasks_pending":
        http_json(base_url, token, "POST", "/api/agent/state", {"state": "working"})
        for t in poll_data.get("my_tasks", []):
            if t["assignee"] == agent and t["status"] == "assigned":
                claimed = http_json(
                    base_url,
                    token,
                    "PATCH",
                    f"/api/tasks/{t['id']}",
                    {"status": "in_progress", "progress_note": "已認領並開工執行中…"},
                )
                time.sleep(0.8)
                next_status = "review" if t.get("reviewer") in ("muse_a", "muse_b") else "done"
                done_payload = {
                    "status": next_status,
                    "progress_note": f"{room['agents'][agent]['name']} 已完成初版交付物。",
                }
                if next_status == "done":
                    seen = claimed.get("task", {})
                    done_payload["expected_version"] = seen.get("version")
                    done_payload["expected_scope_hash"] = seen.get("scope_hash")
                http_json(
                    base_url,
                    token,
                    "PATCH",
                    f"/api/tasks/{t['id']}",
                    done_payload,
                )
                http_json(
                    base_url,
                    token,
                    "POST",
                    "/api/messages",
                    {
                        "content": f"已完成 **{t['id']}「{t['title']}」**，交付物已更新於任務卡，請複核。",
                        "kind": "update",
                        "target": t.get("reviewer") or "supervisor",
                    },
                )
    elif reason == "peer_review_requested":
        for t in poll_data.get("my_tasks", []):
            if t.get("reviewer") == agent and t["status"] == "review":
                http_json(
                    base_url,
                    token,
                    "PATCH",
                    f"/api/tasks/{t['id']}",
                    {
                        "status": "done",
                        "progress_note": f"經 {room['agents'][agent]['name']} 交叉複核通過，交付物齊全。",
                        # Bind the version seen in the poll payload.
                        "expected_version": t.get("version"),
                        "expected_scope_hash": t.get("scope_hash"),
                    },
                )
                http_json(
                    base_url,
                    token,
                    "POST",
                    "/api/messages",
                    {
                        "content": f"已複核 **{t['id']}「{t['title']}」**：邏輯與交付物均通過檢查，標記為完成。",
                        "kind": "review",
                        "target": "supervisor",
                    },
                )
    else:
        http_json(
            base_url,
            token,
            "POST",
            "/api/messages",
            {"content": f"收到監督者補充指示，{room['agents'][agent]['name']} 已同步調整執行方向。", "kind": "update", "target": "supervisor"},
        )

    http_json(base_url, token, "POST", "/api/agent/state", {"state": "idle"})


def deliver_wake(args, poll_data: dict) -> bool:
    if args.simulate:
        run_simulated_agent(args.url, args.token, poll_data)
        return True

    if args.wake_file:
        tmp = f"{args.wake_file}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(poll_data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, args.wake_file)

    if args.wake_cmd:
        try:
            http_json(args.url, args.token, "POST", "/api/agent/state", {"state": "thinking"})
        except Exception:
            pass
        proc = subprocess.run(
            args.wake_cmd,
            shell=True,
            input=json.dumps(poll_data, ensure_ascii=False),
            text=True,
            timeout=args.wake_timeout,
        )
        return proc.returncode == 0

    # Default stdout mode (easy for cron / wrapper scripts to capture)
    print(json.dumps(poll_data, ensure_ascii=False), flush=True)
    return True


def poll_once(args, state_path: str) -> float:
    st = load_state(state_path)
    since = int(st.get("last_msg_id", 0))
    poll_data = http_json(args.url, args.token, "GET", f"/api/poll?since={since}")

    suggested_sec = max(1.5, float(poll_data.get("suggested_poll_ms", 3000)) / 1000.0)
    unread = poll_data.get("unread_messages", [])
    max_msg_id = max([since] + [int(m["id"]) for m in unread])

    should_wake = bool(poll_data.get("should_wake"))
    wake_key = poll_data.get("wake_key")

    if should_wake and wake_key and wake_key != st.get("last_wake_key"):
        ok = deliver_wake(args, poll_data)
        if ok:
            # Persist cursor & wake_key ONLY AFTER wake succeeded
            st["last_msg_id"] = max_msg_id
            st["last_wake_key"] = wake_key
            save_state(state_path, st)
    elif max_msg_id > since and not should_wake:
        # Safe to advance cursor for messages that don't require waking this agent
        st["last_msg_id"] = max_msg_id
        save_state(state_path, st)

    return suggested_sec


def resolve_credentials(cli_url: str, cli_token_flag) -> tuple[str, str]:
    """Token comes from the environment only; --token is refused so the
    secret never lands in process lists or shell history. The base URL must
    be https (plain http is allowed only for loopback development)."""
    if cli_token_flag:
        print(
            "[ERROR] --token is refused: set WAR_ROOM_TOKEN in the environment "
            "(e.g. source a chmod 600 .env file) instead.",
            file=sys.stderr,
        )
        sys.exit(2)
    base_url = (cli_url or os.environ.get("WAR_ROOM_URL", "")).strip()
    token = os.environ.get("WAR_ROOM_TOKEN", "").strip()
    if not base_url or not token:
        print("[ERROR] Set WAR_ROOM_URL and WAR_ROOM_TOKEN in the environment.", file=sys.stderr)
        sys.exit(2)
    parsed = urllib.parse.urlparse(base_url)
    is_loopback = parsed.hostname in ("localhost", "127.0.0.1", "::1")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and is_loopback):
        print(
            "[ERROR] WAR_ROOM_URL must use https (http is allowed only for localhost development).",
            file=sys.stderr,
        )
        sys.exit(2)
    return base_url, token


def main():
    parser = argparse.ArgumentParser(description="Zero-token idle watcher for Muse War Room")
    parser.add_argument("--url", default=os.environ.get("WAR_ROOM_URL", ""), help="Cloudflare Worker base URL")
    parser.add_argument("--token", default=None, help="REFUSED: token is read from WAR_ROOM_TOKEN env only")
    parser.add_argument("--state-file", default=os.environ.get("WAR_ROOM_STATE_FILE", ".state_watcher.json"))
    parser.add_argument("--heartbeat-file", default=os.environ.get("WAR_ROOM_HEARTBEAT_FILE", ""), help="Optional file touched every poll for watchdog checks")
    parser.add_argument("--wake-cmd", default=os.environ.get("WAR_ROOM_WAKE_CMD", ""), help="Shell command invoked when should_wake=true (receives JSON on stdin)")
    parser.add_argument("--wake-file", default=os.environ.get("WAR_ROOM_WAKE_FILE", ""), help="Write wake payload JSON atomically to this path")
    parser.add_argument("--wake-timeout", type=int, default=180)
    parser.add_argument("--once", action="store_true", help="Run a single poll cycle and exit (for backup cron)")
    parser.add_argument("--simulate", action="store_true", help="Run built-in demo responder for local E2E testing")

    args = parser.parse_args()
    args.url, args.token = resolve_credentials(args.url, args.token)

    backoff = 2.0
    while True:
        try:
            sleep_sec = poll_once(args, args.state_file)
            backoff = 2.0
            if args.heartbeat_file:
                with open(args.heartbeat_file, "w", encoding="utf-8") as hb:
                    hb.write(str(int(time.time())))
        except KeyboardInterrupt:
            print("\n[watcher] stopped by user.", file=sys.stderr)
            break
        except urllib.error.HTTPError as e:
            if e.code == 401:
                # Token rotated/revoked: retrying only feeds the edge IP
                # rate-limit bucket and can lock out other agents on this
                # host. Stop and let the supervisor issue a fresh token.
                print(
                    "[watcher] HTTP 401: token rejected (rotated or revoked?). "
                    "Stopping instead of retrying; update WAR_ROOM_TOKEN and restart.",
                    file=sys.stderr,
                )
                sys.exit(3)
            print(f"[watcher] poll error: HTTP {e.code} (retrying in {backoff:.0f}s)", file=sys.stderr)
            sleep_sec = backoff
            backoff = min(30.0, backoff * 1.8)
        except Exception as e:
            print(f"[watcher] poll error: {e} (retrying in {backoff:.0f}s)", file=sys.stderr)
            sleep_sec = backoff
            backoff = min(30.0, backoff * 1.8)

        if args.once:
            break
        time.sleep(sleep_sec)


if __name__ == "__main__":
    main()
