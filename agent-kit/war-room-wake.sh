#!/usr/bin/env bash
# Zero-token Meta Muse Hatch Hook for Cloudflare Muse War Room.
#
# Runs on Muse's OS-level hook runtime ($HATCH_HOOK_RUNTIME) without opening an LLM turn
# unless /api/poll reports should_wake=true with a new wake_key.
#
# Configuration (optional env vars):
#   WAR_ROOM_CLI       Path to the hash-verified muse_cli.py from agent-kit
#   WAR_ROOM_ENV_FILE  Path to .env file exporting WAR_ROOM_URL and WAR_ROOM_TOKEN
#                      (default: $HOME/war-room/.env)
#   WAR_ROOM_STOP_FILE Path of the 401 stop marker (default:
#                      $HATCH_HOOK_STATE_DIR/auth_stop, else
#                      $HOME/war-room/.hook-state/auth_stop). On HTTP 401 the
#                      marker is written and later runs exit silently without
#                      polling, so systemd/hook auto-restart cannot keep
#                      feeding the IP rate-limit bucket. Fix the token, then
#                      delete the marker manually to resume. BOUNDARY: this
#                      only holds when the marker write succeeds. If the
#                      marker cannot be written, the script exits non-zero
#                      (loudly) but each restart will poll once more, get
#                      401, and exit again -- fix the state-dir permissions
#                      instead of relying on restart behaviour.
set -uo pipefail

if [ -z "${HATCH_HOOK_RUNTIME:-}" ] || [ ! -r "$HATCH_HOOK_RUNTIME" ]; then
  echo "[war-room-wake] HATCH_HOOK_RUNTIME is not set or unreadable" >&2
  exit 1
fi
# shellcheck source=/dev/null
source "$HATCH_HOOK_RUNTIME"

if ! command -v jq >/dev/null 2>&1; then
  log "dependency_missing" '{"missing":"jq"}'
  silent "jq missing" '{"missing":"jq"}'
  exit 0
fi

# Load credentials from env file only if not already provided in environment.
ENV_FILE="${WAR_ROOM_ENV_FILE:-$HOME/war-room/.env}"
if [ -z "${WAR_ROOM_URL:-}" ] || [ -z "${WAR_ROOM_TOKEN:-}" ]; then
  if [ -r "$ENV_FILE" ]; then
    set -a
    # shellcheck source=/dev/null
    source "$ENV_FILE"
    set +a
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

resolve_helper() {
  local candidate
  for candidate in \
    "${WAR_ROOM_CLI:-}" \
    "$SCRIPT_DIR/muse_cli.py" \
    "$HOME/war-room/muse_cli.py"; do
    # Only the hash-verified agent-kit helper; no unverified fallback helpers.
    if [ -n "$candidate" ] && [ -r "$candidate" ] && [ "$(basename "$candidate")" = "muse_cli.py" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

atomic_write() {
  local target="$1"
  local value="$2"
  local tmp="${target}.tmp.$$"
  printf '%s' "$value" > "$tmp" && mv -f "$tmp" "$target"
}

HELPER="$(resolve_helper || true)"
if [ -z "$HELPER" ]; then
  log "helper_missing" '{"reason":"no hash-verified muse_cli.py found"}'
  silent "helper missing" '{}'
  exit 0
fi

# Refuse non-https endpoints (loopback development excepted) before the
# token is ever sent; muse_cli.py enforces this too, defence in depth.
# Parse the hostname fully: a prefix check would let
# http://localhost.evil.com or http://localhost@evil.com through.
url_is_allowed() {
  local url="$1" scheme rest authority hostport host port
  case "$url" in
    *://*) ;;
    *) return 1 ;;
  esac
  scheme="${url%%://*}"
  rest="${url#*://}"
  authority="${rest%%/*}"
  authority="${authority%%\?*}"
  authority="${authority%%#*}"
  # Strip any userinfo: the real host is after the last '@'.
  case "$authority" in
    *@*) authority="${authority##*@}" ;;
  esac
  hostport="$authority"
  case "$hostport" in
    \[::1\])
      host="::1"; port=""
      ;;
    \[::1\]:*)
      host="::1"; port="${hostport#\[::1\]:}"
      ;;
    *:*)
      host="${hostport%%:*}"; port="${hostport##*:}"
      ;;
    *)
      host="$hostport"; port=""
      ;;
  esac
  if [ -n "$port" ]; then
    case "$port" in
      *[!0-9]*) return 1 ;;
    esac
  fi
  if [ -z "$host" ]; then
    return 1
  fi
  case "$scheme" in
    https)
      return 0
      ;;
    http)
      case "$host" in
        localhost|127.0.0.1|::1) return 0 ;;
        *) return 1 ;;
      esac
      ;;
    *)
      return 1
      ;;
  esac
}

if ! url_is_allowed "${WAR_ROOM_URL:-}"; then
  log "url_not_https" '{"reason":"WAR_ROOM_URL must be https (loopback http excepted)"}'
  silent "url not https" '{}'
  exit 0
fi

STATE_DIR="${HATCH_HOOK_STATE_DIR:-$HOME/war-room/.hook-state}"
if ! mkdir -p "$STATE_DIR" 2>/dev/null; then
  echo "[war-room-wake] cannot create state dir: $STATE_DIR" >&2
  log "state_dir_failed" '{"reason":"mkdir state dir failed"}'
  exit 3
fi
WAKE_STATE_FILE="$STATE_DIR/last_wake_key"
CURSOR_STATE_FILE="$STATE_DIR/last_msg_id"
STOP_FILE="${WAR_ROOM_STOP_FILE:-$STATE_DIR/auth_stop}"

# A previous 401 wrote the stop marker: stay silent without polling until a
# human fixes the token and deletes the marker. This covers systemd
# Restart= loops ONLY when the marker write succeeded; if it failed, each
# restart polls once, gets 401, and exits non-zero (see header boundary).
if [ -e "$STOP_FILE" ]; then
  log "auth_stop" '{"reason":"401 stop marker present; fix token and delete marker to resume"}'
  silent "auth stopped (401 marker)" '{}'
  exit 0
fi

LAST_MSG_ID="0"
if [ -r "$CURSOR_STATE_FILE" ]; then
  RAW_CURSOR="$(cat "$CURSOR_STATE_FILE" 2>/dev/null || true)"
  if [[ "$RAW_CURSOR" =~ ^[0-9]+$ ]]; then
    LAST_MSG_ID="$RAW_CURSOR"
  fi
fi

# --since cursor prevents phantom re-wakes on old EXECUTING messages.
# No fallback invocation: if the verified helper fails, stay silent.
OUT=""
ERR_FILE="$(mktemp "${TMPDIR:-/tmp}/war-room-wake-err.XXXXXX" 2>/dev/null || echo "$STATE_DIR/.poll_err")"
HELPER_EXIT=0
OUT="$(python3 "$HELPER" poll --since "$LAST_MSG_ID" 2>"$ERR_FILE")" || HELPER_EXIT=$?
# muse_cli.py exits 3 on HTTP 401 (dedicated code); grep is a fallback for
# older helpers. Either way: write the stop marker and never poll again
# until a human fixes the token and deletes it (mirrors watcher exit 3).
if [ "$HELPER_EXIT" -eq 3 ] || grep -q "HTTP 401" "$ERR_FILE" 2>/dev/null; then
  rm -f "$ERR_FILE"
  if ! printf '401 at %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo unknown)" > "$STOP_FILE" 2>/dev/null; then
    # Marker write failed: do not swallow it and keep polling into the IP
    # rate-limit bucket on every restart. Fail loudly with non-zero exit.
    echo "[war-room-wake] poll returned 401 but stop marker could not be written: $STOP_FILE" >&2
    log "auth_stop_write_failed" '{"reason":"401 stop marker write failed; exiting non-zero instead of re-polling"}'
    exit 3
  fi
  log "auth_401_stop" '{"reason":"poll returned 401; stop marker written"}'
  silent "auth 401; stopped" '{}'
  exit 0
fi
rm -f "$ERR_FILE"

if [ -z "$OUT" ]; then
  log "poll_failed" '{"reason":"helper produced no output"}'
  silent "poll failed" '{}'
  exit 0
fi

PARSED="$(printf '%s' "$OUT" | jq -r '
  [
    (if .ok == true then "true" else "false" end),
    ((.agent // "none") | tostring | gsub("[\u001f\r\n]"; " ")),
    (if .should_wake == true then "true" else "false" end),
    ((.wake_key // "") | tostring | gsub("[\u001f\r\n]"; " ")),
    ((.wake_reason // "") | tostring | gsub("[\u001f\r\n]"; " ")),
    ((.room.phase // "unknown") | tostring | gsub("[\u001f\r\n]"; " ")),
    ((([.unread_messages[]?.id // 0] | max) // 0) | tostring)
  ] | join("\u001f")
' 2>/dev/null || true)"

if [ -z "$PARSED" ]; then
  log "poll_parse_failed" '{"reason":"invalid JSON from helper"}'
  silent "poll parse failed" '{}'
  exit 0
fi

IFS=$'\x1f' read -r OK AGENT SHOULD_WAKE WAKE_KEY WAKE_REASON PHASE UNREAD_MAX <<< "$PARSED"

if ! [[ "${UNREAD_MAX:-0}" =~ ^[0-9]+$ ]]; then
  UNREAD_MAX=0
fi
if [ "$UNREAD_MAX" -gt "$LAST_MSG_ID" ]; then
  MAX_MSG_ID="$UNREAD_MAX"
else
  MAX_MSG_ID="$LAST_MSG_ID"
fi

OK_JSON="false"
[ "$OK" = "true" ] && OK_JSON="true"
SHOULD_WAKE_JSON="false"
[ "$SHOULD_WAKE" = "true" ] && SHOULD_WAKE_JSON="true"

POLL_META="$(jq -cn \
  --argjson ok "$OK_JSON" \
  --arg agent "$AGENT" \
  --arg phase "$PHASE" \
  --argjson should_wake "$SHOULD_WAKE_JSON" \
  --arg wake_key "$WAKE_KEY" \
  --arg wake_reason "$WAKE_REASON" \
  --argjson since "$LAST_MSG_ID" \
  --argjson max_msg_id "$MAX_MSG_ID" \
  '{ok:$ok,agent:$agent,phase:$phase,should_wake:$should_wake,wake_key:$wake_key,wake_reason:$wake_reason,since:$since,max_msg_id:$max_msg_id}')"

log "poll" "$POLL_META"

if [ "$OK" != "true" ]; then
  NOT_OK_META="$(jq -cn --arg agent "$AGENT" '{agent:$agent}')"
  silent "poll not ok" "$NOT_OK_META"
  exit 0
fi

if [ "$SHOULD_WAKE" = "true" ] && [ -n "$WAKE_KEY" ]; then
  LAST_WAKE=""
  [ -r "$WAKE_STATE_FILE" ] && LAST_WAKE="$(cat "$WAKE_STATE_FILE" 2>/dev/null || true)"
  if [ "$WAKE_KEY" != "$LAST_WAKE" ]; then
    if [ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]; then
      atomic_write "$WAKE_STATE_FILE" "$WAKE_KEY"
      if [ "$MAX_MSG_ID" -gt "$LAST_MSG_ID" ]; then
        atomic_write "$CURSOR_STATE_FILE" "$MAX_MSG_ID"
      fi
    fi
    WAKE_META="$(jq -cn \
      --arg wake_key "$WAKE_KEY" \
      --arg wake_reason "$WAKE_REASON" \
      --arg phase "$PHASE" \
      --arg agent "$AGENT" \
      --argjson max_msg_id "$MAX_MSG_ID" \
      '{wake_key:$wake_key,wake_reason:$wake_reason,phase:$phase,agent:$agent,max_msg_id:$max_msg_id}')"
    LABEL="${WAKE_REASON:-turn}"
    wake "war room ($LABEL): $WAKE_KEY" "$WAKE_META"
    exit 0
  fi

  # Same wake_key already delivered; keep cursor unchanged so newly arriving
  # supervisor/peer messages remain unread until the pending wake completes.
  DUP_META="$(jq -cn --arg phase "$PHASE" --arg wake_key "$WAKE_KEY" '{phase:$phase,wake_key:$wake_key}')"
  silent "wake already delivered" "$DUP_META"
  exit 0
fi

if [ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ] && [ "$MAX_MSG_ID" -gt "$LAST_MSG_ID" ]; then
  atomic_write "$CURSOR_STATE_FILE" "$MAX_MSG_ID"
fi

SILENT_META="$(jq -cn --arg phase "$PHASE" --argjson cursor "$MAX_MSG_ID" '{phase:$phase,cursor:$cursor}')"
silent "no new turn" "$SILENT_META"
