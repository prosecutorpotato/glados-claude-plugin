/**
 * GLaDOS TTS — Pi extension (@earendil-works/pi-coding-agent)
 *
 * Adapts the GLaDOS neural-TTS personality to Pi's extension system. The TTS
 * engine (Flask server + Forward Tacotron / HiFiGAN) and its shell scripts are
 * UNCHANGED; this file wires Pi lifecycle events + slash commands to the existing
 * scripts under ../bin AND injects the GLaDOS personality into the system prompt.
 * It is the Pi-native equivalent of the Claude / Cortex JSON hook definitions in
 * ../hooks/hooks.json.
 *
 * Event mapping (Claude/Cortex  ->  Pi):
 *   Stop         ->  agent_settled      speak the final assistant response
 *   SessionEnd   ->  session_shutdown   (reason "quit": unregister + stop server)
 *   personality  ->  before_agent_start (inject GLaDOS voice while /glados is on)
 *   slash cmds   ->  pi.registerCommand
 *
 * Path resolution:
 *   install.sh substitutes the absolute plugin root into the __PLUGIN_DIR__
 *   placeholder below. When run straight from the repo (un-substituted, e.g.
 *   `pi -e plugin/pi/glados-tts.ts`), we fall back to deriving the root from
 *   this file's own location.
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const BASH = "bash";

// Substituted by install.sh (see the __PLUGIN_DIR__ placeholder). Falls back to
// this file's directory (.. => the `plugin/` dir) when run from the repo.
let PLUGIN_ROOT = "__PLUGIN_DIR__";
if (!existsSync(join(PLUGIN_ROOT, "bin", "speak.sh"))) {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidate = join(here, "..");
    if (existsSync(join(candidate, "bin", "speak.sh"))) {
        PLUGIN_ROOT = candidate;
    }
}

// install.sh substitutes the plugin root into the installed extension copy, but
// only on the single `let PLUGIN_ROOT = ...` assignment (anchored sed). So the
// token below is left untouched — yet we still assemble it from two pieces, as
// defense-in-depth: if install.sh ever regressed to a global `sed`, the
// contiguous token wouldn't exist in source to be clobbered into `//<path>/g`
// (a SyntaxError that broke the whole module and registered nothing — the
// install-time bug caught only by a smoke test, not by type-check/import of the
// un-substituted repo copy).
const PLUGIN_DIR_PLACEHOLDER = "__" + "PLUGIN_DIR__";

const script = (name: string): string => join(PLUGIN_ROOT, "bin", name);

/**
 * Run a bin script fully detached so it never blocks Pi or its lifecycle.
 *
 * speak.sh / session_end.sh already fork their heavy work (TTS synthesis, server
 * start) into the background and exit fast, so this is a cheap fire-and-forget.
 * Never throws: a TTS wiring failure must not break the host agent.
 */
function runDetached(name: string): void {
    try {
        const child = spawn(BASH, [script(name)], {
            detached: true,
            stdio: "ignore",
            env: process.env,
        });
        // Ignore spawn-time errors (missing script, etc.) without crashing.
        child.on("error", () => {});
        child.unref();
    } catch {
        // swallow — best-effort only
    }
}

/** Surface a message only when a UI is available (interactive TUI / RPC). */
function notify(ctx: ExtensionContext, message: string): void {
    if (ctx.hasUI) ctx.ui.notify(message, "info");
}

// ---------------------------------------------------------------------
// Personality source of truth.
//
// The GLaDOS personality lives in ../skills/glados (SKILL.md + the 6 voice files)
// — the SAME files the Claude/Cortex skill system consumes, so there is one source
// of truth and no drift. At activation we read them, strip the SKILL.md frontmatter
// and its "## Activation" run-the-script section (a side effect, not voice),
// substitute any leftover __PLUGIN_DIR__ placeholder, and cache the result.
// ---------------------------------------------------------------------
let personalityCache: string | undefined;

function loadPersonality(): string {
    if (personalityCache !== undefined) return personalityCache;
    const dir = join(PLUGIN_ROOT, "skills", "glados");
    let entries: string[] = [];
    try {
        entries = readdirSync(dir).filter((f) => f.endsWith(".md"));
    } catch {
        personalityCache = "";
        return "";
    }
    // SKILL.md (the main instructions) first, then the voice sub-patterns by name.
    entries.sort((a, b) => {
        if (a === "SKILL.md") return -1;
        if (b === "SKILL.md") return 1;
        return a.localeCompare(b);
    });
    const parts: string[] = [];
    for (const file of entries) {
        let text: string;
        try {
            text = readFileSync(join(dir, file), "utf8");
        } catch {
            continue;
        }
        if (file === "SKILL.md") {
            // Drop the YAML frontmatter (--- ... ---).
            text = text.replace(/^---\n[\s\S]*?\n---\n/, "");
            // Drop the "## Activation" section: it runs glados_activate.sh, which the
            // /glados command already does — keep that out of the voice.
            text = text.replace(/^##\s+Activation\b[\s\S]*?\n---\s*$/m, "");
        }
        // Defensive: substitute any remaining plugin-root placeholder, then trim.
        // PLUGIN_DIR_PLACEHOLDER is assembled so install.sh's sed can't clobber
        // the regex; the arrow-function replacer (vs. a string argument) makes a
        // literal '$' in PLUGIN_ROOT bind literally instead of as a $&/$1 pattern.
        text = text.replace(new RegExp(PLUGIN_DIR_PLACEHOLDER, "g"), () => PLUGIN_ROOT).trim();
        if (text) parts.push(text);
    }
    personalityCache = parts.join("\n\n");
    return personalityCache;
}

export default function gladosTtsExtension(pi: ExtensionAPI): void {
    // In-memory opt-in flag: when on, the GLaDOS personality is injected into the
    // system prompt on every agent run. It resets on session replacement (new/
    // resume/fork/reload); re-run /glados after such navigation.
    let gladosMode = false;

    // ---------------------------------------------------------------------
    // TTS: speak the final assistant response when the agent fully settles.
    // (Stop-equivalent. agent_settled is the notification-only boundary where
    // Pi guarantees it will not continue running automatically.)
    //
    // speak.sh guards opt-in / mute / server-alive, so firing on every settle is
    // safe and cheap — a no-op bash exit for non-opted-in sessions.
    // ---------------------------------------------------------------------
    pi.on("agent_settled", () => {
        runDetached("speak.sh");
    });

    // ---------------------------------------------------------------------
    // Cleanup: on real teardown only. session_shutdown also fires for
    // "reload" / "new" / "resume" / "fork" (session replacement, not teardown);
    // only "quit" is the true SessionEnd equivalent.
    // ---------------------------------------------------------------------
    pi.on("session_shutdown", (event) => {
        if (event.reason === "quit") {
            runDetached("session_end.sh");
        }
    });

    // ---------------------------------------------------------------------
    // Personality: inject the GLaDOS voice into the system prompt for every agent
    // run while gladosMode is on (the "ACTIVE EVERY RESPONSE" guarantee). Mirrors
    // examples/extensions/pirate.ts. Returns nothing (no injection) when off or
    // when the skill files can't be read — TTS and commands are unaffected.
    // ---------------------------------------------------------------------
    pi.on("before_agent_start", async (event) => {
        if (!gladosMode) return undefined;
        const personality = loadPersonality();
        if (!personality) return undefined;
        return { systemPrompt: event.systemPrompt + "\n\n" + personality };
    });

    // ---------------------------------------------------------------------
    // Slash commands — mirror the Claude/Cortex command set. Fast, purely
    // stateful commands run and report via pi.exec (they finish in ms); server
    // lifecycle commands (/glados, /glados_restart_server) are slow, so they
    // fire detached with an immediate acknowledgement.
    // ---------------------------------------------------------------------
    const runStateful = async (name: string, scriptName: string, ctx: ExtensionContext): Promise<void> => {
        const result = await pi.exec(BASH, [script(scriptName)], { timeout: 30_000 });
        const firstLine = (result.stdout || result.stderr || "").trim().split("\n")[0];
        notify(ctx, firstLine || `/${name} (exit ${result.code})`);
    };

    // /glados — enable the GLaDOS personality + TTS opt-in for this session.
    // Personality is injected on subsequent agent runs (see before_agent_start);
    // TTS starts on demand. Detached because the server's first model load is slow.
    pi.registerCommand("glados", {
        description: "Activate GLaDOS personality + TTS voice for this session",
        handler: async (_args, ctx) => {
            gladosMode = true;
            runDetached("glados_activate.sh");
            notify(ctx, "GLaDOS online. Personality and TTS active for this session.");
        },
    });

    // /glados_restart_server — restart the TTS server (detached: model load is slow).
    pi.registerCommand("glados_restart_server", {
        description: "Restart the GLaDOS TTS server",
        handler: async (_args, ctx) => {
            runDetached("glados_restart_server.sh");
            notify(ctx, "GLaDOS TTS server restarting…");
        },
    });

    // Fast stateful commands (await + report the script's own status line).
    pi.registerCommand("glados_off", {
        description: "Deactivate GLaDOS personality + TTS for this session",
        handler: async (_args, ctx) => {
            gladosMode = false;
            await runStateful("glados_off", "glados_off.sh", ctx);
        },
    });

    pi.registerCommand("glados_off_all", {
        description: "Deactivate GLaDOS TTS for all sessions and stop the server",
        handler: async (_args, ctx) => {
            await runStateful("glados_off_all", "glados_off_all.sh", ctx);
        },
    });

    pi.registerCommand("glados_mute", {
        description: "Mute GLaDOS TTS audio globally",
        handler: async (_args, ctx) => {
            await runStateful("glados_mute", "glados_mute.sh", ctx);
        },
    });

    pi.registerCommand("glados_unmute", {
        description: "Unmute GLaDOS TTS audio globally",
        handler: async (_args, ctx) => {
            await runStateful("glados_unmute", "glados_unmute.sh", ctx);
        },
    });

    pi.registerCommand("glados_mute_session", {
        description: "Mute GLaDOS TTS for this session only",
        handler: async (_args, ctx) => {
            await runStateful("glados_mute_session", "glados_mute_session.sh", ctx);
        },
    });

    pi.registerCommand("glados_unmute_session", {
        description: "Unmute GLaDOS TTS for this session only",
        handler: async (_args, ctx) => {
            await runStateful("glados_unmute_session", "glados_unmute_session.sh", ctx);
        },
    });
}
