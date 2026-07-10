#!/usr/bin/env bash
# state-dir.sh - Resolve GLADOS_STATE_DIR based on active tool environment
#
# Runtime state (sessions, mute flags, PID, logs, audio cache) lives outside
# the git repo in a platform-appropriate location:
#   Cortex Code: ~/.snowflake/cortex/cache/glados/
#   Claude Code:  ~/.claude/cache/glados/
#   Fallback:     ~/.local/state/glados-tts/

if [[ -n "${GLADOS_STATE_DIR:-}" ]]; then
    # Already set (e.g. by parent script or env override)
    :
elif [[ -n "${CORTEX_SESSION_ID:-}" ]]; then
    GLADOS_STATE_DIR="${HOME}/.snowflake/cortex/cache/glados"
elif [[ -n "${CLAUDE_SESSION_ID:-}" ]]; then
    GLADOS_STATE_DIR="${HOME}/.claude/cache/glados"
else
    GLADOS_STATE_DIR="${HOME}/.local/state/glados-tts"
fi

export GLADOS_STATE_DIR
mkdir -p "${GLADOS_STATE_DIR}"

# Resolve the current session id the SAME way the Stop hook (speak.sh) does, so
# interactive scripts register/mute the exact session the hook later looks up.
#
# The Stop hook receives the real session_id on stdin from the tool. Interactive
# skill/command scripts get no stdin, and Claude Code does not export
# CLAUDE_SESSION_ID into their environment, so resolving from the env var alone
# registered a bogus "unknown" marker that never matched the hook. Resolution:
#   1. CORTEX_SESSION_ID / CLAUDE_SESSION_ID, if the tool set one (Cortex Code).
#   2. Otherwise the newest Claude Code transcript for the current working dir
#      (~/.claude/projects/<cwd-with-/-and-.-as-->/<session-id>.jsonl).
#   3. Otherwise "unknown".
resolve_session_id() {
    if [[ -n "${CORTEX_SESSION_ID:-}" ]]; then
        printf '%s\n' "${CORTEX_SESSION_ID}"
        return
    fi
    if [[ -n "${CLAUDE_SESSION_ID:-}" ]]; then
        printf '%s\n' "${CLAUDE_SESSION_ID}"
        return
    fi

    local projects_dir="${HOME}/.claude/projects"
    if [[ -d "${projects_dir}" ]]; then
        local key newest
        key=$(pwd | sed 's/[/.]/-/g')
        newest=$(ls -t "${projects_dir}/${key}"/*.jsonl 2>/dev/null | head -1 || true)
        if [[ -z "${newest}" ]]; then
            # Fall back to the newest transcript across all projects.
            newest=$(ls -t "${projects_dir}"/*/*.jsonl 2>/dev/null | head -1 || true)
        fi
        if [[ -n "${newest}" ]]; then
            basename "${newest}" .jsonl
            return
        fi
    fi

    printf '%s\n' "unknown"
}
