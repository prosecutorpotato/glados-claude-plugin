# Pi (pi-coding-agent) Compatibility Plan

Branch: `pi-compat` (off `main` @ `bb6c84a`)
Status: **IMPLEMENTED** on branch `pi-compat` (this was the design plan; the shipped
implementation is the source of truth). The plan diverged from the final build in three
ways — see "Shipped vs. plan" below.
Author: synthesized from full codebase + Pi-harness investigation (CLAUDE.md, install.sh,
uninstall.sh, all `plugin/bin/*.sh`, `plugin/lib/*.sh`, `engine.py`, `SKILL.md`, and the live
Pi docs + environment in this session).

## Shipped vs. plan (read first)

The implementation is functionally equivalent to this plan but differs in three structural ways;
the shipped code is authoritative:

| Plan | Shipped |
|------|---------|
| Separate `speak-pi.sh` bridge + `turn_end` event | Single Pi-aware `speak.sh` (`if [[ -n ${PI_CODING_AGENT} ]]`) on `agent_settled` |
| Separate `glados_deactivate.sh` + `GLADOS_SESSION_ID` env | `resolve_session_id()` in `plugin/lib/session-id.sh` (`GLADOS_SESSION_ID > PI_SESSION_ID > CORTEX > CLAUDE > "unknown"`) |
| Extension named `glados.extension.ts` | `plugin/pi/glados-tts.ts` (dropped to `~/.pi/agent/extensions/glados/index.ts`) |
| `extract-response.py` rejected for Pi | **Verified** `extract-response.py` handles Pi's `message`/`content:[{type:text}]` schema as-is (no change needed) |
| Personality via `before_agent_start` only | `before_agent_start` injection **+** GLaDOS installed as a native Pi skill (`~/.agents/skills/glados/`, progressive-disclosure) |


---

## 1. Objective & non-goals

**Objective:** Add a **Pi** integration to the GLaDOS TTS plugin that mirrors the existing
Claude Code / Cortex Code behavior (personality + neural TTS on opt-in), **without changing any
existing Claude/Cortex behavior**.

**Non-goals:**
- No rewrite of the TTS engine (`tts/`, `engine.py`, `glados.py`) — reuse it as-is.
- No npm dependencies for the extension (Pi resolves host imports).
- No changes to how Claude/Cortex sessions behave, resolve state, or are installed/uninstalled.
- No new Python. The Pi side is a TypeScript extension + one new bash bridge script.

**Guiding invariant:** every edit to shared files is **additive** (new branch / new env-var
override / new function / new file). When the Pi env vars are absent, existing code paths execute
byte-for-byte as today.

---

## 2. Architecture recap (unchanged)

- **Opt-in model.** A session is registered by touching an empty marker
  `$GLADOS_STATE_DIR/sessions/<session-id>`. Audio plays only for registered, non-muted sessions.
- **Mute hierarchy:** global (`.muted`) > per-session (`.muted-<id>`).
- **State dir** resolved by `plugin/lib/state-dir.sh` with precedence:
  `GLADOS_STATE_DIR` env → `CORTEX_SESSION_ID` set → `CLAUDE_SESSION_ID` set →
  fallback `~/.local/state/glados-tts`.
- **TTS server:** Flask on `127.0.0.1:8124`, started on demand by `serve.sh`, pid stored per
  state dir. `stop.sh` only kills the pid in *its own* state dir (so a platform only stops a
  server it started — this is what makes multi-platform coexistence already safe).
- **Speak path:** `speak.sh` (Stop hook) → guard (registered? server up? not muted? has text?) →
  chunk at sentence boundaries (≤900 chars) → `GET /synthesize/<text>` → play via `afplay`/`aplay`,
  all in a fire-and-forget background subshell so text is never delayed.
- **Claude/Cortex hooks:** `Stop` → `speak.sh`; `SessionEnd` → `session_end.sh`.
- **Commands:** 7 `.md` command files (`glados_mute`, `glados_unmute`, `glados_mute_session`,
  `glados_unmute_session`, `glados_restart_server`, `glados_off`, `glados_off_all`).

---

## 3. Pi ↔ Claude/Cortex mapping

| Claude/Cortex concept | Pi equivalent |
|---|---|
| Personality **skill** (`SKILL.md` + 6 voice files), activated by `/glados` | Extension appends the GLaDOS personality to the system prompt in **`before_agent_start`** when an in-memory `gladosMode` flag is on (the `pirate.ts` pattern). Flag set by the `/glados` command. |
| **Stop hook** → `speak.sh` | **`turn_end`** event, guarded to final text turns (`event.outcome === "completed"` && `event.toolResults.length === 0`), which spawns a new `speak-pi.sh` **fire-and-forget**. |
| **SessionEnd hook** → `session_end.sh` | **`session_shutdown`** with `reason === "quit"` → spawn `glados_deactivate.sh` (removes marker, stops server if empty). |
| **Slash commands** (`.md` files) | `pi.registerCommand(...)` for each, spawning the matching existing `plugin/bin/glados_*.sh`. |
| Session opt-in marker | Same marker file, keyed by `ctx.sessionManager.getSessionId()`. |
| State-dir detection (CORTEX/CLAUDE) | New **`PI_CODING_AGENT`** branch in `state-dir.sh` + extension sets `GLADOS_STATE_DIR`/`GLADOS_SESSION_ID` explicitly. |
| `install.sh` `register_cortex_code` / `register_claude_code` | New **`register_pi()`** (drops the extension into `~/.pi/agent/extensions/glados/`); existing fns untouched. |
| `uninstall.sh` `unregister_cortex_code` / `unregister_claude_code` | New **`unregister_pi()`**; existing fns untouched. |

**Verified live this session:** the Pi process exposes `PI_CODING_AGENT=true`, `PI_SESSION_ID`,
`PI_SESSION_FILE` (inherited by shell tools and child processes). This confirms env-based
detection works.

---

## 4. Design decisions (with rationale)

1. **Personality injection = `before_agent_start` + in-memory flag** (mirrors `pirate.ts`).
   Simplest, persistent for the session's life, no transcript mutation.
   - *Personality source (single source of truth):* the extension reads the plugin's skill files at
     load — `plugin/skills/glados/SKILL.md` (body only, stripping the `## Activation` section and
     the `__PLUGIN_DIR__` line) concatenated with the 6 `*.md` voice files — and caches the string.
     No content duplication; no drift. *(Alternative: install-time `personality.md` — rejected to
     avoid a second copy that can drift.)*

2. **Speak = new `plugin/bin/speak-pi.sh`, spawned fire-and-forget on `turn_end`.**
   - Reads response **text from stdin** (Pi gives us the text directly, so `extract-response.py`
     is not needed for Pi).
   - Uses `GLADOS_SESSION_ID` + `GLADOS_STATE_DIR` from env (set by the extension).
   - Reuses the exact guard + chunk/synthesize/play tail of `speak.sh`, **without modifying
     `speak.sh`**. For v1 it is **standalone** (copy the tail) to guarantee zero risk to the
     Claude/Cortex path. A later optional task factors the shared tail into
     `plugin/lib/speak-text.sh` with a byte-identical regression check.
   - Fire-and-forget: `spawn("bash", [speakPiPath])`, write text to stdin, `unref()`, **do not
     await** — so text is never delayed (mirrors `speak.sh`'s `& disown`).

3. **Lifecycle:** `/glados` sets `gladosMode=true` and spawns `glados_activate.sh` (with
   `GLADOS_SESSION_ID` + `GLADOS_STATE_DIR` env so the marker uses the Pi session id + Pi state
   dir). `session_shutdown` with `reason === "quit"` spawns `glados_deactivate.sh`.
   - **Gate deactivation on `reason === "quit"` only.** A `/reload` keeps the same session, so
     deactivating on reload would kill TTS for a live session — avoid that. `new`/`resume`/`fork`
     are navigation, not teardown; any stale marker is harmless (its id never fires `turn_end`
     again) and is cleared by `/glados_off_all`. (v1 keeps it minimal and correct.)

4. **Commands via `registerCommand`.** One per action, each spawning the matching existing
   `plugin/bin/glados_*.sh` with `GLADOS_SESSION_ID` + `GLADOS_STATE_DIR` env:
   `glados`, `glados_off`, `glados_mute`, `glados_unmute`, `glados_mute_session`,
   `glados_unmute_session`, `glados_off_all`, `glados_restart_server`.

5. **Extension placement & discovery.** Source template at `plugin/pi/glados.extension.ts` with a
   `__PLUGIN_DIR__` placeholder; `install.sh` `register_pi()` sed-substitutes the absolute plugin
   path and drops it to `~/.pi/agent/extensions/glados/index.ts` (auto-discovered subdirectory
   `index.ts`, no `settings.json` change — same pattern as the cortex skill). Runtime resolution
   relative to the dropped file won't work (it's far from `plugin/`), so **install-time
   substitution is required**. Extension is pure TS using host-provided imports
   (`@earendil-works/pi-coding-agent`, `typebox`) — **no npm install**, no `package.json` needed.

6. **Additive shared edits (must not alter Claude/Cortex):**
   - `state-dir.sh`: new branch, **after** the CLAUDE branch and **before** the fallback — when
     `PI_CODING_AGENT` is set, `GLADOS_STATE_DIR` = `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/cache/glados`.
   - `glados_activate.sh`, `glados_deactivate.sh`, `glados_mute.sh`, `glados_unmute.sh`: prepend
     `GLADOS_SESSION_ID` to the session-id chain
     (`${GLADOS_SESSION_ID:-${CORTEX_SESSION_ID:-${CLAUDE_SESSION_ID:-unknown}}}`). Only changes
     behavior when `GLADOS_SESSION_ID` is set (only the Pi extension sets it).
   - `install.sh`: add `register_pi()` + call it. `uninstall.sh`: add `unregister_pi()`.
   - `README.md` + `CLAUDE.md`: document the Pi integration.

---

## 5. Files to add / modify

**New**
- `plugin/pi/glados.extension.ts` — the Pi extension (source, with `__PLUGIN_DIR__` placeholder).
- `plugin/bin/speak-pi.sh` — Pi speak bridge (reads text from stdin; reuses guard + tail).
- `docs/pi-compat-plan.md` — this plan.
- *(optional)* `plugin/lib/speak-text.sh` — factored shared speak tail (Task 8).

**Modified (additive only)**
- `plugin/lib/state-dir.sh` — new `PI_CODING_AGENT` branch.
- `plugin/bin/glados_activate.sh`, `glados_deactivate.sh`, `glados_mute.sh`, `glados_unmute.sh` —
  `GLADOS_SESSION_ID` override prepended.
- `install.sh` — `register_pi()` (+ call).
- `uninstall.sh` — `unregister_pi()` (+ call).
- `README.md`, `CLAUDE.md` — docs.

**Unchanged (hard invariant):** `speak.sh`, `session_end.sh`, `serve.sh`, `stop.sh`,
`glados_off.sh`, `glados_off_all.sh`, `glados_restart_server.sh`, `glados_mute_session.sh`,
`glados_unmute_session.sh`, `extract-response.py`, `tts/**`, and the existing
`register_cortex_code` / `register_claude_code` / `unregister_*` logic.

---

## 6. Sequenced tasks (one per worker; sequential — one local model at a time)

Each task lists files, the exact change, why, and a verification command.

### Task 1 — PI branch in `state-dir.sh`
- **Change:** after the `CLAUDE_SESSION_ID` branch and before the `else` fallback, add:
  ```bash
  elif [[ -n "${PI_CODING_AGENT:-}" ]]; then
      GLADOS_STATE_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/cache/glados"
  ```
- **Why:** gives Pi its own state dir without touching existing precedence.
- **Verify:** `bash -n plugin/lib/state-dir.sh`; confirm the CORTEX/CLAUDE/fallback branches are
  textually unchanged (diff); `PI_CODING_AGENT=1 GLADOS_STATE_DIR= bash -c 'source plugin/lib/state-dir.sh; echo "$GLADOS_STATE_DIR"'` prints the Pi path.

### Task 2 — `GLADOS_SESSION_ID` override in session scripts
- **Change:** in `glados_activate.sh`, `glados_deactivate.sh`, `glados_mute.sh`, `glados_unmute.sh`,
  replace the session-id line with:
  ```bash
  SESSION_ID="${GLADOS_SESSION_ID:-${CORTEX_SESSION_ID:-${CLAUDE_SESSION_ID:-unknown}}}"
  ```
- **Why:** lets the extension pin the session id explicitly; default path unchanged when unset.
- **Verify:** `bash -n` each; run each with no env → still resolves to `unknown`/existing behavior;
  run with `GLADOS_SESSION_ID=abc` → uses `abc`.

### Task 3 — new `plugin/bin/speak-pi.sh`
- **Change:** standalone script: `set -euo pipefail`; source `tts-helpers.sh`; read all of stdin
  into `RESPONSE_TEXT`; guard (marker exists for `$GLADOS_SESSION_ID`? server running? not global
  mute? not per-session mute? non-empty text?); then the chunk/synthesize/play tail from
  `speak.sh` (chunk ≤900 at sentence boundaries → `curl /synthesize/<enc>` → `afplay`/`aplay` →
  `rm` temp). No transcript parsing.
- **Why:** Pi hands us text directly; keep the Claude path (`speak.sh`) untouched.
- **Verify:** `bash -n plugin/bin/speak-pi.sh`; manual: start server, touch a marker,
  `printf 'Hello test subject' | GLADOS_SESSION_ID=x GLADOS_STATE_DIR=/tmp/glados-test bash plugin/bin/speak-pi.sh`
  → audio plays.

### Task 4 — new `plugin/pi/glados.extension.ts`
- **Change:** `export default function (pi) { ... }` with:
  - `before_agent_start`: if `gladosMode`, return `{ systemPrompt: event.systemPrompt + PERSONALITY }`
    where `PERSONALITY` is loaded at startup from the skill files (strip `## Activation` +
    `__PLUGIN_DIR__`).
  - `turn_end`: if `gladosMode` && `event.outcome === "completed"` && `event.toolResults.length === 0`,
    extract text from `event.message`, `spawn("bash", [__PLUGIN_DIR__ + "/bin/speak-pi.sh"])`,
    write text to stdin, `unref()`, do not await.
  - `session_shutdown`: if `event.reason === "quit"`, spawn `glados_deactivate.sh` with
    `GLADOS_SESSION_ID` + `GLADOS_STATE_DIR` env (from `ctx.sessionManager.getSessionId()` /
    resolved Pi dir).
  - `registerCommand` for the 8 commands above, each spawning the matching `glados_*.sh` with
    `GLADOS_SESSION_ID` + `GLADOS_STATE_DIR` env; `/glados` also sets `gladosMode` and spawns
    `glados_activate.sh`; `/glados_off` sets `gladosMode=false` and spawns `glados_deactivate.sh`.
  - `__PLUGIN_DIR__` placeholder for the absolute plugin path.
- **Why:** this is the entire Pi surface.
- **Verify:** load via `pi -e ./plugin/pi/glados.extension.ts` (after a local `__PLUGIN_DIR__`
  substitution test) and confirm `/glados` etc. appear; `tsc --noEmit` (or jiti load) for
  type/parsing sanity. **Confirm `event.message` text shape** (content blocks vs string) during
  this task — see open questions.

### Task 5 — `install.sh` `register_pi()`
- **Change:** add `register_pi()` that creates `~/.pi/agent/extensions/glados/` and
  `sed "s|__PLUGIN_DIR__|${PLUGIN_DIR}|g" plugin/pi/glados.extension.ts >
  ~/.pi/agent/extensions/glados/index.ts` (idempotent overwrite). Call it after
  `register_claude_code`. No `settings.json` edit (auto-discovery).
- **Why:** mirrors the cortex skill install; enables Pi with no settings change.
- **Verify:** run `install.sh` (or the function alone); confirm the dropped `index.ts` has the real
  absolute path substituted and no `__PLUGIN_DIR__` remains; `pi -e` loads it.

### Task 6 — `uninstall.sh` `unregister_pi()`
- **Change:** add `unregister_pi()` that `rm -rf ~/.pi/agent/extensions/glados/` (guarded). Call it
  after `unregister_claude_code`.
- **Verify:** run `uninstall.sh`; confirm the extension dir is gone and cortex/claude unregister
  still runs.

### Task 7 — Docs
- **Change:** `README.md` — add Pi to the platform table, install notes (no npm install needed for
  the extension; `/glados` works in Pi via the extension), and note Pi uses a TS extension rather
  than hook `.md` files. `CLAUDE.md` — add a "Pi integration" subsection to Architecture (events
  used, state-dir branch, session-id override, extension location).
- **Verify:** `git diff --stat`; read for accuracy against the implemented behavior.

### Task 8 (optional) — factor shared speak tail
- **Change:** extract the guard + chunk/synthesize/play tail into `plugin/lib/speak-text.sh`,
  sourced by both `speak.sh` and `speak-pi.sh`, **proving `speak.sh` output is byte-identical**.
- **Why:** reduces duplication *only if* the regression check passes; otherwise skip.
- **Verify:** diff `speak.sh` behavior before/after; `bash -n` both.

---

## 7. DO-NOT-BREAK-Claude/Cortex invariant checklist

- [ ] `speak.sh`, `session_end.sh`, `serve.sh`, `stop.sh`, `glados_off.sh`, `glados_off_all.sh`,
      `glados_restart_server.sh`, `glados_mute_session.sh`, `glados_unmute_session.sh`,
      `extract-response.py`, `tts/**` are **not modified**.
- [ ] `register_cortex_code` / `register_claude_code` / `unregister_*` bodies unchanged.
- [ ] `state-dir.sh`: new branch is **inserted**, existing branches textually identical.
- [ ] session-id override uses `GLADOS_SESSION_ID:-…` so default behavior is unchanged when unset.
- [ ] No edit to `settings.json` merge logic for cortex/claude.
- [ ] Regression: a cortex/claude session still registers, speaks, mutes, and tears down as today.

---

## 8. Open questions / decisions to confirm

1. **Speak trigger: `turn_end` vs `agent_settled`.** Recommend `turn_end` (completed + no tool
   results) = Claude's "Stop = final text turn." Confirm `event.message` carries the assistant text
   and its exact shape (string vs content-block array) so extraction is correct.
2. **`gladosMode` persistence across session replacement.** In-memory flag resets on
   new/resume/fork/reload. v1: re-run `/glados` after such navigation. Optional enhancement:
   `session_start` rehydrates `gladosMode` if a marker already exists (default **off** to avoid
   surprising resumed sessions).
3. **Personality source.** Read skill files at load (recommended, single source) vs a generated
   `personality.md`. Confirm the `## Activation`-section strip regex handles the `SKILL.md` layout.
4. **Extension loads with no `package.json`.** Confirm a bare `~/.pi/agent/extensions/glados/index.ts`
   resolves host imports (`@earendil-works/pi-coding-agent`, `typebox`) via jiti. If not, add a
   minimal `package.json` with `pi.extensions`.
5. **Deactivation scope.** v1 = `reason === "quit"` only. Confirm that's acceptable vs cleaning up
   on `new`/`resume` (lingering markers are harmless; cleared by `/glados_off_all`).

---

## 9. Verification (end-to-end)

- `for f in plugin/bin/*.sh plugin/lib/*.sh; do bash -n "$f"; done` — all clean (existing + new).
- **Load:** drop/`pi -e` the extension → `/glados`, `/glados_off`, `/glados_mute`, … appear.
- **Smoke:** `/glados` → next assistant turn is spoken (afplay runs, audio plays); `/glados_off`
  stops it; `/glados_mute` / `/glados_unmute` and session variants behave.
- **Regression:** `install.sh` still registers cortex/claude hooks + commands; a cortex/claude
  session still speaks and tears down.
- **Coexistence:** a Pi session and a Claude session can run together; ending the Pi session does
  not stop the Claude-started server (verified by `stop.sh` pid-file scoping).

---

## 10. Suggested execution order

Tasks 1 → 8 sequentially (each is one worker, small + verifiable). After the code tasks, run a
**reviewer** pass on the full diff, then a live smoke test (Task 9) by the user in a real Pi
session. Task 8 is optional and gated on its byte-identical regression check.
