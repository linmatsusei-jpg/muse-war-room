#!/usr/bin/env python3
"""Zero-dependency CLI for a Meta Muse agent to interact with Cloudflare Muse War Room."""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid



class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse redirects so the Authorization header can never be carried
    to a different host by a 3xx response."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirectHandler())

def api_request(base_url: str, token: str, method: str, path: str, payload=None):
    url = f"{base_url.rstrip('/')}{path}"
    data = None
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "User-Agent": "MuseWarRoomCLI/1.0",
    }
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _OPENER.open(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        print(f"[ERROR] HTTP {e.code}: {body}", file=sys.stderr)
        # Dedicated exit code so wake.sh/watcher can stop instead of
        # retrying a rejected token into the IP rate-limit bucket.
        sys.exit(3 if e.code == 401 else 1)
    except urllib.error.URLError as e:
        print(f"[ERROR] Network error: {e.reason}", file=sys.stderr)
        sys.exit(1)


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


def wait_for_turn(base_url: str, token: str, timeout_sec: int, since: int) -> None:
    """Block politely inside an active Muse session until should_wake is True or timeout."""
    deadline = time.time() + max(5, timeout_sec)
    cursor = since
    while True:
        res = api_request(base_url, token, "GET", f"/api/poll?since={cursor}")
        unread = res.get("unread_messages", [])
        if unread:
            cursor = max(cursor, max(int(m["id"]) for m in unread))

        if res.get("should_wake"):
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return

        phase = res.get("room", {}).get("phase")
        if phase in ("PAUSED", "AWAITING_CONFIRM"):
            print(json.dumps({"ok": True, "stopped_reason": f"room_phase_{phase}", "room": res["room"]}, ensure_ascii=False, indent=2))
            sys.exit(2)

        remaining = deadline - time.time()
        if remaining <= 0:
            print(json.dumps({"ok": True, "stopped_reason": "timeout", "room": res["room"]}, ensure_ascii=False, indent=2))
            sys.exit(2)

        sleep_sec = min(remaining, max(1.5, float(res.get("suggested_poll_ms", 2500)) / 1000.0))
        time.sleep(sleep_sec)


def main():
    parser = argparse.ArgumentParser(description="Muse War Room Agent CLI")
    parser.add_argument("--url", default=os.environ.get("WAR_ROOM_URL", ""), help="Cloudflare Worker base URL")
    parser.add_argument("--token", default=None, help="REFUSED: token is read from WAR_ROOM_TOKEN env only")

    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("status", help="Show room phase, turn budget, and task board")

    p_poll = sub.add_parser("poll", help="Run a single /api/poll check and print JSON (for Hatch hooks)")
    p_poll.add_argument("--since", type=int, default=0, help="Last seen message ID")
    p_poll.add_argument("--state", choices=["idle", "thinking", "working"], default=None, help="Optional presence state")

    p_hist = sub.add_parser("history", help="Show recent chat messages")
    p_hist.add_argument("--limit", type=int, default=25)

    p_wait = sub.add_parser("wait-turn", help="Wait inside an active session until it is your turn or a task is assigned")
    p_wait.add_argument("--timeout", type=int, default=180, help="Max seconds to wait before exiting with code 2")
    p_wait.add_argument("--since", type=int, default=0, help="Last seen message ID")

    p_send = sub.add_parser("send", help="Post a message to the war room")
    p_send.add_argument("content", help="Message text")
    p_send.add_argument("--kind", default="chat", choices=["chat", "proposal", "update", "review"])
    p_send.add_argument("--target", default=None, help="Target participant ID, supervisor, or all")
    p_send.add_argument("--topic", default=None, help="Optional topic_id (defaults to active topic)")
    p_send.add_argument("--reply-to", type=int, default=None, help="Optional message ID to quote/reply to")
    p_send.add_argument("--ready", action="store_true", help="Signal that discussion is ready for Supervisor confirmation")
    p_send.add_argument("--idempotency-key", default=None, help="Optional client_msg_id for safe retries")

    sub.add_parser("pass", help="Silently yield turn without posting chat clutter")

    p_prop = sub.add_parser("propose-task", help="Propose a draft task for Supervisor approval")
    p_prop.add_argument("--title", required=True)
    p_prop.add_argument("--assignee", required=True, help="Participant ID (e.g. muse_a, muse_b, muse_c)")
    p_prop.add_argument("--desc", default="")
    p_prop.add_argument("--forbidden", default="", help="Explicit forbidden actions (locked into scope_hash on confirm)")
    p_prop.add_argument("--deliverable", default="")
    p_prop.add_argument("--reviewer", default=None, help="Reviewer participant ID or supervisor")
    p_prop.add_argument("--topic", default=None, help="Optional topic_id")

    p_upd = sub.add_parser("update-task", help="Update progress or status of an assigned/reviewed task")
    p_upd.add_argument("task_id", help="Task ID (e.g. T-001)")
    p_upd.add_argument("--status", choices=["in_progress", "review", "done", "blocked"])
    p_upd.add_argument("--note", default=None, help="Progress or blocker note")
    p_upd.add_argument("--approve", action="store_true",
                       help="Record reviewer/supervisor approval (task must be in review; combine with --status done to approve and close)")
    p_upd.add_argument("--revoke-approval", action="store_true",
                       help="Revoke a previously recorded review approval")
    p_upd.add_argument("--expected-version", type=int, default=None,
                       help="Task version you actually reviewed (REQUIRED together with "
                            "--expected-scope-hash for --approve and --status done; the CLI "
                            "never fetches the latest version for you)")
    p_upd.add_argument("--expected-scope-hash", default=None,
                       help="Task scope_hash you actually reviewed (see --expected-version)")

    p_state = sub.add_parser("set-state", help="Report agent presence activity state")
    p_state.add_argument("state", choices=["idle", "thinking", "working"])

    args = parser.parse_args()
    args.url, args.token = resolve_credentials(args.url, args.token)

    if args.cmd == "status":
        res = api_request(args.url, args.token, "GET", "/api/snapshot?limit=10")
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "poll":
        qs = f"/api/poll?since={max(0, args.since)}"
        if args.state:
            qs += f"&state={args.state}"
        res = api_request(args.url, args.token, "GET", qs)
        print(json.dumps(res, ensure_ascii=False))
    elif args.cmd == "history":
        res = api_request(args.url, args.token, "GET", f"/api/messages?limit={args.limit}")
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "wait-turn":
        wait_for_turn(args.url, args.token, args.timeout, args.since)
    elif args.cmd == "send":
        payload = {
            "content": args.content,
            "kind": args.kind,
            "client_msg_id": args.idempotency_key or f"cli-{uuid.uuid4().hex[:12]}",
            "ready_for_confirm": args.ready,
        }
        if args.target:
            payload["target"] = args.target
        if args.topic:
            payload["topic_id"] = args.topic
        if args.reply_to is not None:
            payload["reply_to_id"] = args.reply_to
        res = api_request(args.url, args.token, "POST", "/api/messages", payload)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "pass":
        res = api_request(args.url, args.token, "POST", "/api/messages", {"content": "", "kind": "pass"})
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "propose-task":
        payload = {
            "title": args.title,
            "description": args.desc,
            "forbidden": args.forbidden,
            "assignee": args.assignee,
            "deliverable": args.deliverable,
        }
        if args.reviewer:
            payload["reviewer"] = args.reviewer
        if args.topic:
            payload["topic_id"] = args.topic
        res = api_request(args.url, args.token, "POST", "/api/tasks", payload)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "update-task":
        payload = {}
        if args.status:
            payload["status"] = args.status
        if args.note is not None:
            payload["progress_note"] = args.note
        if args.approve:
            payload["review_approved"] = True
        if args.revoke_approval:
            payload["review_approved"] = False
        # Approval/close must bind the version the reviewer actually saw.
        # The CLI must NOT fetch the latest version and bind that: it would
        # approve content nobody reviewed if the task changed after review.
        # Missing either field stops here; nothing is sent.
        if args.approve or args.status == "done":
            if args.expected_version is None or not args.expected_scope_hash:
                print(
                    "[ERROR] --approve / --status done requires BOTH "
                    "--expected-version and --expected-scope-hash from the task "
                    "version you actually reviewed (read it via status/poll first, "
                    "then approve that exact version). Nothing was sent.",
                    file=sys.stderr,
                )
                sys.exit(2)
            payload["expected_version"] = args.expected_version
            payload["expected_scope_hash"] = args.expected_scope_hash
        res = api_request(args.url, args.token, "PATCH", f"/api/tasks/{args.task_id}", payload)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "set-state":
        res = api_request(args.url, args.token, "POST", "/api/agent/state", {"state": args.state})
        print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
