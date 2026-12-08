#!/usr/bin/env bash
# state-dir.sh - Resolve GLADOS_STATE_DIR based on active tool environment
#
# Runtime state (sessions, mute flags, PID, logs, audio cache) lives outside
# the git repo in a platform-appropriate location:
#   Pi coding agent: ~/.pi/agent/cache/glados/   (detected via PI_CODING_AGENT)
#   Cortex Code:     ~/.snowflake/cortex/cache/glados/
#   Claude Code:      ~/.claude/cache/glados/
#   Fallback:         ~/.local/state/glados-tts/

if [[ -n "${GLADOS_STATE_DIR:-}" ]]; then
    # Already set (e.g. by parent script or env override)
    :
elif [[ -n "${PI_CODING_AGENT:-}" ]]; then
    GLADOS_STATE_DIR="${HOME}/.pi/agent/cache/glados"
elif [[ -n "${CORTEX_SESSION_ID:-}" ]]; then
    GLADOS_STATE_DIR="${HOME}/.snowflake/cortex/cache/glados"
elif [[ -n "${CLAUDE_SESSION_ID:-}" ]]; then
    GLADOS_STATE_DIR="${HOME}/.claude/cache/glados"
else
    GLADOS_STATE_DIR="${HOME}/.local/state/glados-tts"
fi

export GLADOS_STATE_DIR
mkdir -p "${GLADOS_STATE_DIR}"
