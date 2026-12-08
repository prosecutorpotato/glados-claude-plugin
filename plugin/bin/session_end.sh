#!/usr/bin/env bash
# session_end.sh - Clean up session registration on session end (SessionEnd hook)
# Removes the session's opt-in marker and per-session mute file.
# Stops the TTS server if no sessions remain active.

set -euo pipefail

PLUGIN_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "${PLUGIN_ROOT}/lib/tts-helpers.sh"
source "${PLUGIN_ROOT}/lib/session-id.sh"

# Resolve the session id to clean up.
#   Pi passes PI_SESSION_ID via env; Claude/Cortex pass a JSON payload on stdin.
if [[ -n "${PI_CODING_AGENT:-}" ]]; then
    SESSION_ID="$(resolve_session_id)"
else
    INPUT=$(cat)
    SESSION_ID=$(echo "${INPUT}" | python3 -c "
import sys, json
data = json.load(sys.stdin)
print(data.get('session_id', ''))
" 2>/dev/null || echo "")
fi

if [[ -z "${SESSION_ID}" ]]; then
    exit 0
fi
# Pi's resolve_session_id() can yield the literal "unknown" when no session id is
# present. Guard only the Pi path so the Claude/Cortex stdin path stays
# byte-equivalent to main (its JSON session_id is never the string "unknown").
if [[ -n "${PI_CODING_AGENT:-}" && "${SESSION_ID}" == "unknown" ]]; then
    exit 0
fi

SESSIONS_DIR="${GLADOS_STATE_DIR}/sessions"

# Remove session registration and per-session mute
rm -f "${SESSIONS_DIR}/${SESSION_ID}"
rm -f "${SESSIONS_DIR}/.muted-${SESSION_ID}"

# If no sessions remain opted in, stop the server
ACTIVE_SESSIONS=$(find "${SESSIONS_DIR}" -maxdepth 1 -type f ! -name '.*' 2>/dev/null | wc -l)

if [[ "${ACTIVE_SESSIONS}" -eq 0 ]] && is_server_running; then
    "${PLUGIN_ROOT}/bin/stop.sh"
fi

exit 0
