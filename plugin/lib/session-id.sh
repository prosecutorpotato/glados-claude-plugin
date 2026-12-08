#!/usr/bin/env bash
# session-id.sh - Resolve the active session id across coding-agent platforms.
#
# Priority (highest first):
#   1. GLADOS_SESSION_ID   - explicit override (useful for tests / custom wiring)
#   2. PI_SESSION_ID       - Pi (@earendil-works/pi-coding-agent) exports this
#   3. CORTEX_SESSION_ID   - Cortex Code
#   4. CLAUDE_SESSION_ID   - Claude Code
#   5. "unknown"           - fallback (single shared session)
#
# Source this file, then call:  SESSION_ID="$(resolve_session_id)"

resolve_session_id() {
    if [[ -n "${GLADOS_SESSION_ID:-}" ]]; then
        printf '%s' "${GLADOS_SESSION_ID}"
    elif [[ -n "${PI_SESSION_ID:-}" ]]; then
        printf '%s' "${PI_SESSION_ID}"
    elif [[ -n "${CORTEX_SESSION_ID:-}" ]]; then
        printf '%s' "${CORTEX_SESSION_ID}"
    elif [[ -n "${CLAUDE_SESSION_ID:-}" ]]; then
        printf '%s' "${CLAUDE_SESSION_ID}"
    else
        printf '%s' "unknown"
    fi
}
