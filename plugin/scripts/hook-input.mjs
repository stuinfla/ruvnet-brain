#!/usr/bin/env node
// plugin/scripts/hook-input.mjs — the ONE parser every PreToolUse gate uses to read Claude Code's
// hook event.
//
// WHY (2026-07-18, ADR-0021). Every gate hand-rolled a bash regex to pull fields out of the JSON
// payload: field() { local re="\"$1\"[[:space:]]*:[[:space:]]*\"([^\"]*)\""; ... }. `([^"]*)` cannot
// cross a `"`, and a JSON-escaped `\"` is still a literal `"` byte in the raw text — so ANY command
// containing a quote was silently TRUNCATED at the first one. That fails OPEN on exactly the commands
// most worth inspecting (issue #13 fixed this in verify-interface.sh, but design-wall.sh — written
// AFTER — reintroduced the identical bug, because the fix lived in one file's inline `node -e` instead
// of a shared, tested module). JSON string escaping is not a regular language; only a real parser is
// correct. This is that parser, in ONE place, with ONE known-bad fixture test (hook-input.test.mjs),
// imported by every gate.
//
// CLI (what the bash gates call — mirrors the inline `node -e` they used to each carry):
//   printf '%s' "$INPUT" | node hook-input.mjs tool_name        -> prints event.tool_name
//   printf '%s' "$INPUT" | node hook-input.mjs command          -> prints tool_input.command (|| .command)
//   printf '%s' "$INPUT" | node hook-input.mjs field a.b.c      -> prints an arbitrary dotted path
//   printf '%s' "$INPUT" | node hook-input.mjs invocations a,b  -> one TAB-separated line per
//                                                                   EXECUTABLE invocation of any
//                                                                   named tool, anywhere in the
//                                                                   command: `tool<TAB>arg…`
//                                                                   (issues #12/#17/#41/#44)
//
// CONTRACT: prints "" and exits 0 on ANY parse failure or missing field. It NEVER throws to the caller
// and NEVER exits nonzero on bad input — a gate that breaks the shell protects nothing, so fail-open
// (empty string, exit 0) is the invariant. The gate decides policy from the (possibly empty) value.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from './entrypoint.mjs';

// ── ANTIGRAVITY CLI PAYLOADS (#563) ──────────────────────────────────────────────────────────────
//
// Antigravity CLI hook payloads identify conversations via `conversationId` (and carry `cwd`,
// `workspacePaths`, `artifactDirectoryPath`, `transcriptPath`, `toolCall`, `stepIdx`,
// `lastUserInput`, `fullyIdle`, `terminationReason`, etc.; public doc examples omit `hookEventName`).
// Classify Antigravity BEFORE Grok so a string `hookEventName` never misclassifies it as Grok, and
// retain `transcriptPath` / Stop fields raw without inventing Claude transcripts or completed turns.
export const ANTIGRAVITY_TOOL_ALIASES = Object.freeze({
  run_command: 'Bash',
  view_file: 'Read',
  read_file: 'Read',
  write_file: 'Write',
  write_to_file: 'Write',
  edit_file: 'Edit',
  replace_file_content: 'Edit',
  multi_replace_file_content: 'MultiEdit',
});

const ANTIGRAVITY_ARG_MAP = Object.freeze({
  run_command: (args) => ({ command: typeof args.CommandLine === 'string' ? args.CommandLine : args.command }),
  view_file: (args) => ({ file_path: args.AbsolutePath }),
  read_file: (args) => ({ file_path: typeof args.Path === 'string' ? args.Path : args.AbsolutePath }),
  write_file: (args) => ({ file_path: args.Path, content: args.Content }),
  write_to_file: (args) => ({ file_path: args.TargetFile, content: args.CodeContent }),
  edit_file: (args) => ({ file_path: args.Path, old_string: args.Target, new_string: args.Replacement }),
  replace_file_content: (args) => ({
    file_path: args.TargetFile,
    old_string: args.TargetContent,
    new_string: args.ReplacementContent,
  }),
  multi_replace_file_content: (args) => ({ file_path: args.TargetFile }),
});

/** True for a native (or already-normalized) Antigravity CLI hook payload (#563). */
export function isAntigravityEvent(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
  if (typeof ev.conversationId !== 'string' || !ev.conversationId.trim()) return false;
  // Grok envelopes carry sessionId / toolName / toolInput; Claude & Codex carry session_id without host='antigravity'.
  if (ev.host === 'grok' || typeof ev.sessionId === 'string' || typeof ev.toolName === 'string'
    || (ev.toolInput && typeof ev.toolInput === 'object')) return false;
  if (typeof ev.session_id === 'string' && ev.host !== 'antigravity') return false;
  return (
    ev.host === 'antigravity'
    || typeof ev.cwd === 'string'
    || Array.isArray(ev.workspacePaths)
    || typeof ev.artifactDirectoryPath === 'string'
    || typeof ev.transcriptPath === 'string'
    || typeof ev.hookEventName === 'string'
    || (Boolean(ev.toolCall) && typeof ev.toolCall === 'object' && !Array.isArray(ev.toolCall))
    || Number.isSafeInteger(ev.stepIdx)
    || typeof ev.lastUserInput === 'string'
    || typeof ev.fullyIdle === 'boolean'
    || typeof ev.terminationReason === 'string'
  );
}

function normalizeAntigravityEvent(event) {
  const call = event.toolCall && typeof event.toolCall === 'object' && !Array.isArray(event.toolCall)
    ? event.toolCall
    : null;
  let toolNameOut;
  let hostToolName;
  let toolUseId;
  let toolInput;

  if (call) {
    if (typeof call.name === 'string') {
      toolNameOut = Object.prototype.hasOwnProperty.call(ANTIGRAVITY_TOOL_ALIASES, call.name)
        ? ANTIGRAVITY_TOOL_ALIASES[call.name]
        : call.name;
      if (toolNameOut !== call.name) hostToolName = call.name;
    }
    if (typeof call.id === 'string') toolUseId = call.id;
    if (call.args && typeof call.args === 'object' && !Array.isArray(call.args)) {
      const mapped = Object.prototype.hasOwnProperty.call(ANTIGRAVITY_ARG_MAP, call.name)
        ? ANTIGRAVITY_ARG_MAP[call.name](call.args)
        : {};
      toolInput = {};
      for (const [k, v] of Object.entries(mapped)) {
        if (typeof v === 'string') toolInput[k] = v;
      }
      // Keep canonical scalar fields (file_path, command) ahead of large content / PascalCase args
      // so prefix-bounded guards (64 KiB) observe tool_name and file_path on large writes.
      for (const [k, v] of Object.entries(call.args)) {
        if (!Object.prototype.hasOwnProperty.call(toolInput, k)) toolInput[k] = v;
      }
    }
  }

  const normalizedFields = {
    host: 'antigravity',
    session_id: event.conversationId,
    ...(typeof event.hookEventName === 'string' ? { hook_event_name: event.hookEventName } : {}),
    ...(typeof event.cwd === 'string' ? { cwd: event.cwd } : {}),
    ...(toolNameOut !== undefined ? { tool_name: toolNameOut } : {}),
    ...(hostToolName !== undefined ? { host_tool_name: hostToolName } : {}),
    ...(toolUseId !== undefined ? { tool_use_id: toolUseId } : {}),
    ...(toolInput !== undefined ? { tool_input: toolInput } : {}),
  };
  const out = { ...normalizedFields, ...event, ...normalizedFields };
  if (typeof event.lastUserInput === 'string' && out.prompt === undefined) out.prompt = event.lastUserInput;
  if (call && typeof event.error === 'string' && event.error.trim()) {
    out.tool_response = {
      ...(out.tool_response && typeof out.tool_response === 'object' && !Array.isArray(out.tool_response)
        ? out.tool_response
        : {}),
      error: event.error,
      is_error: true,
      isError: true,
    };
  }
  return out;
}

// ── GROK CLI PAYLOADS (4.5) ──────────────────────────────────────────────────────────────────────
//
// Grok CLI runs Claude-format hooks (its docs: ~/.grok/docs/user-guide/10-hooks.md, "Hook Locations"
// and "Tool Name Aliases"), but its payload is not Claude's. Captured from grok 1.0.13
// (tests/fixtures/hook-payloads/grok/):
//   · event names are snake_case: hook_event_name "pre_tool_use", "stop", "user_prompt_submit";
//   · tool names are Grok's own: the measured file tool is `write` (docs also name `search_replace`,
//     and `run_terminal_command` / `run_terminal_cmd` for the shell);
//   · camelCase fields (hookEventName, toolName, toolInput, toolResult, stopHookActive,
//     lastAssistantMessage) with snake_case duplicates for SOME of them only — the Stop payload has no
//     `stop_hook_active` and no `last_assistant_message` at all.
// A Grok matcher written with Claude names still fires (Grok aliases Write→its tool in the MATCHER), but
// the payload keeps the native name — so every policy that compared tool_name to "Write" saw "write" and
// silently allowed. Normalising HERE, in the one parser, means every consumer reads Claude's shape.
// Only a payload that is recognisably Grok's or Antigravity's is rewritten; a Claude or Codex payload comes back untouched.
export const GROK_TOOL_ALIASES = Object.freeze({
  write: 'Write', search_replace: 'Edit', edit: 'Edit', multi_edit: 'MultiEdit',
  run_terminal_command: 'Bash', run_terminal_cmd: 'Bash', read_file: 'Read', grep: 'Grep',
  list_dir: 'Glob', web_search: 'WebSearch', web_fetch: 'WebFetch', spawn_subagent: 'Task', task: 'Task',
});

/** Gemini CLI native hook event & tool normalization (#554). */
export const GEMINI_EVENT_MAP = Object.freeze({
  SessionStart: 'SessionStart',
  SessionEnd: 'SessionEnd',
  BeforeAgent: 'UserPromptSubmit',
  AfterAgent: 'Stop',
  BeforeTool: 'PreToolUse',
  AfterTool: 'PostToolUse',
});

export const GEMINI_TOOL_ALIASES = Object.freeze({
  run_shell_command: 'Bash',
  write_file: 'Write',
  replace: 'Edit',
  read_file: 'Read',
  glob: 'Glob',
  search_file_content: 'Grep',
  web_fetch: 'WebFetch',
  google_web_search: 'WebSearch',
});

/** True for a native Gemini CLI hook payload (BeforeAgent/AfterAgent/BeforeTool/AfterTool or host='gemini'). */
export function isGeminiEvent(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
  if (ev.host === 'gemini') return true;
  const evName = ev.hook_event_name || ev.hookEventName || '';
  if (['BeforeAgent', 'AfterAgent', 'BeforeTool', 'AfterTool'].includes(evName)) return true;
  if (typeof ev.prompt_response === 'string' && typeof ev.session_id === 'string') return true;
  return false;
}

export function normalizeGeminiEvent(ev) {
  if (!isGeminiEvent(ev)) return ev;
  const out = { ...ev, host: 'gemini' };
  const rawEvent = ev.hook_event_name || ev.hookEventName || '';
  if (Object.prototype.hasOwnProperty.call(GEMINI_EVENT_MAP, rawEvent)) {
    out.hook_event_name = GEMINI_EVENT_MAP[rawEvent];
    out.host_event_name = rawEvent;
  }
  if (out.session_id === undefined && typeof ev.sessionId === 'string') out.session_id = ev.sessionId;
  if (out.last_assistant_message === undefined && typeof ev.prompt_response === 'string') {
    out.last_assistant_message = ev.prompt_response;
  }
  const nativeTool = typeof ev.tool_name === 'string' ? ev.tool_name : (typeof ev.toolName === 'string' ? ev.toolName : undefined);
  if (nativeTool !== undefined) {
    const mapped = Object.prototype.hasOwnProperty.call(GEMINI_TOOL_ALIASES, nativeTool)
      ? GEMINI_TOOL_ALIASES[nativeTool]
      : canonicalToolName(nativeTool);
    out.tool_name = mapped;
    if (mapped !== nativeTool) out.host_tool_name = nativeTool;
  }
  if (out.tool_input === undefined && ev.tool_args && typeof ev.tool_args === 'object') {
    out.tool_input = ev.tool_args;
  }
  if (out.tool_input && typeof out.tool_input === 'object') {
    const ti = { ...out.tool_input };
    if (ti.file_path === undefined && typeof ti.path === 'string') ti.file_path = ti.path;
    if (ti.command === undefined && typeof ti.cmd === 'string') ti.command = ti.cmd;
    out.tool_input = ti;
  }
  return out;
}

/** True for a payload in Grok's shape (camelCase envelope, or a snake_case lowercase event name). */
export function isGrokEvent(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
  if (isAntigravityEvent(ev) || isGeminiEvent(ev)) return false;
  if (typeof ev.hookEventName === 'string') return true;
  return typeof ev.hook_event_name === 'string' && /^[a-z]+(?:_[a-z]+)+$|^stop$/.test(ev.hook_event_name);
}

const pascalEvent = (e) => String(e).split('_').filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1)).join('');

/** Claude's tool name for a host tool name (Grok's `write` → `Write`, AGY's `run_command` → `Bash`); unknown names pass through. */
export function canonicalToolName(name) {
  const s = typeof name === 'string' ? name : '';
  if (Object.prototype.hasOwnProperty.call(GROK_TOOL_ALIASES, s)) return GROK_TOOL_ALIASES[s];
  if (Object.prototype.hasOwnProperty.call(ANTIGRAVITY_TOOL_ALIASES, s)) return ANTIGRAVITY_TOOL_ALIASES[s];
  if (Object.prototype.hasOwnProperty.call(GEMINI_TOOL_ALIASES, s)) return GEMINI_TOOL_ALIASES[s];
  return s;
}

/**
 * Is this a FILE-WRITE tool, on any host? Case-insensitive, so a host that spells Write in another case
 * (Grok's `write`) can never walk past a write guard again. apply_patch is Codex's raw name.
 */
const WRITE_TOOLS = new Set([
  'write', 'edit', 'multiedit', 'multi_edit', 'notebookedit', 'search_replace', 'apply_patch',
  'write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content', 'replace',
]);
export function isWriteTool(name) {
  return typeof name === 'string' && WRITE_TOOLS.has(name.toLowerCase());
}

/** A Claude-shaped copy of a Grok, Antigravity, or Gemini payload; any other payload is returned as-is (same object). */
export function normalizeHostEvent(ev) {
  if (isAntigravityEvent(ev)) return normalizeAntigravityEvent(ev);
  if (isGeminiEvent(ev)) return normalizeGeminiEvent(ev);
  if (!isGrokEvent(ev)) return ev;
  const out = { ...ev };
  const set = (snake, camel) => { if (out[snake] === undefined && ev[camel] !== undefined) out[snake] = ev[camel]; };
  out.hook_event_name = pascalEvent(ev.hook_event_name || ev.hookEventName || '');
  set('session_id', 'sessionId');
  set('transcript_path', 'transcriptPath');
  set('permission_mode', 'permissionMode');
  set('tool_input', 'toolInput');
  set('tool_response', 'toolResult');
  set('tool_use_id', 'toolUseId');
  set('stop_hook_active', 'stopHookActive');
  set('last_assistant_message', 'lastAssistantMessage');
  const native = typeof ev.tool_name === 'string' ? ev.tool_name : (typeof ev.toolName === 'string' ? ev.toolName : undefined);
  if (native !== undefined) {
    out.tool_name = canonicalToolName(native);
    if (out.tool_name !== native) out.host_tool_name = native;
  }
  out.host = 'grok';
  return out;
}

/** The raw payload TEXT, rewritten to Claude's shape only when it is a Grok, Antigravity, or Gemini payload (else unchanged bytes). */
export function normalizePayloadText(raw) {
  const ev = (() => { try { const j = JSON.parse(raw); return j && typeof j === 'object' ? j : null; } catch { return null; } })();
  return ev && (isAntigravityEvent(ev) || isGeminiEvent(ev) || isGrokEvent(ev)) ? JSON.stringify(normalizeHostEvent(ev)) : raw;
}

/** Parse the raw stdin payload into the hook event object (Claude-shaped), or null if it isn't valid JSON. */
export function parseHookEvent(raw) {
  try {
    const j = JSON.parse(raw);
    return j && typeof j === 'object' ? normalizeHostEvent(j) : null;
  } catch {
    return null;
  }
}

/**
 * Read one hook envelope without requiring EOF.
 *
 * Claude Code normally closes stdin after writing one JSON object. A defensive hook must also
 * survive a host/adapter that leaves the pipe open, especially on Windows where readFileSync(0)
 * waits for EOF even after all envelope bytes are available.
 */
export function readStdinBounded({ maxBytes = 65536, idleMs = 50, emptyMs = 250 } = {}) {
  if (process.stdin.isTTY) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    let idleTimer;
    let emptyTimer;

    const cleanup = () => {
      clearTimeout(idleTimer);
      clearTimeout(emptyTimer);
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onError);
      process.stdin.pause();
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, bytes));
    };
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, idleMs);
    };
    const onData = (chunk) => {
      clearTimeout(emptyTimer);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - bytes;
      if (remaining > 0) {
        const kept = buf.subarray(0, remaining);
        chunks.push(kept);
        bytes += kept.length;
      }
      if (bytes >= maxBytes) finish();
      else armIdle();
    };
    const onEnd = () => finish();
    const onError = () => finish();

    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onError);
    emptyTimer = setTimeout(finish, emptyMs);
    process.stdin.resume();
  });
}

/**
 * The Stop-hook payload with its provenance, shared by every Stop gate (was a verbatim copy in
 * continuation-gate and grounding-turn-gate). Three sources, treated differently by callers:
 * 'tty' (run bare, never force), 'unreadable' (read/parse failed — fs.readFileSync(0) throws EAGAIN
 * intermittently on macOS; laundering that into {} would read as a fresh stop), 'stdin' (parsed — the
 * only source allowed to force). ADR-043.
 */
export async function readStopHookInput() {
  if (process.stdin.isTTY) return { __source: 'tty' };
  try {
    const raw = (await readStdinBounded()).toString('utf8');
    return { ...normalizeHostEvent(JSON.parse(raw || '{}')), __source: 'stdin' };
  } catch { return { __source: 'unreadable' }; }
}

/** The tool being invoked ("Bash", "Write", …), or "" if absent. */
export function toolName(ev) {
  return ev && typeof ev.tool_name === 'string' ? canonicalToolName(ev.tool_name) : '';
}

/**
 * The Bash command, read from tool_input.command (Claude Code's real shape) with a top-level
 * `.command` fallback. Correctly returns the WHOLE string including embedded quotes — the bug the
 * old bash regex could not: `git commit -m "fix \"x\""` came back truncated at the first quote.
 */
export function commandOf(ev) {
  if (!ev) return '';
  const c = (ev.tool_input && ev.tool_input.command) ?? ev.command;
  return typeof c === 'string' ? c : '';
}

/**
 * The raw tool_response value from a PostToolUse event, untouched — a plain string for most MCP
 * tools, an object for Bash. Verified live 2026-07-28 (ADR-058 §D3 VERIFY-FIRST clause) that the
 * real Bash shape is `{ stdout, stderr, interrupted, isImage, noOutputExpected }` — see
 * tests/fixtures/signal-watch/bash-posttooluse-envelopes.json for the captured envelopes and their
 * provenance. Returns null when the field is absent, so a caller can tell "no response" from "empty
 * string". This is the ONE place PostToolUse consumers read the field from, per the anti-corruption
 * boundary in docs/ddd/0013-verdict-and-signal-context.md ("envelope field access ... never appear
 * outside it") — callers convert this into their own small typed shape; this function invents none.
 */
export function rawToolResponse(ev) {
  if (!ev || typeof ev !== 'object' || !('tool_response' in ev)) return null;
  return ev.tool_response;
}

// ── HARNESS-GENERATED PROMPT DETECTION (H2) ─────────────────────────────────────────────────────
//
// WHY THIS LIVES HERE, and not only in scripts/correction-detect.mjs where it started. Background
// task notifications, slash-command scaffolding, and other harness-authored bookkeeping arrive on
// UserPromptSubmit exactly like real user text — wrapped in tags such as <task-notification>,
// <local-command-caveat>, <command-name>, <local-command-stdout>, and <system-reminder>. None of
// that is something a human typed, but before this fix every UserPromptSubmit consumer that reads
// `prompt`/`user_prompt`/`input` reacted to it as if it were a real prompt: grounding-turn-mark.mjs
// could arm the Stop-time grounding gate off a harness message that happens to mention a rUv term,
// unprompted-runtime.mjs's producers could fire advisories at a background notification, and
// capacity-aware-parallel-work.mjs could recommend a parallel-work fan-out for text nobody wrote.
// scripts/correction-detect.mjs already carried the exact regex list needed to recognise these
// (HARNESS_TEMPLATES, built from live corpus evidence — see that file's header for the measured
// 29%-of-holdout-pool finding that justified it) but as a private, unexported-to-this-purpose copy
// nothing else could reuse. This is now the ONE owner; correction-detect.mjs re-exports its old name
// from here instead of keeping its own literal array (tests/unit/hook-input-harness.test.mjs proves
// the two never drift).
export const HARNESS_GENERATED_PATTERNS = [
  /\[Your previous response/i,
  /\[Request interrupted/i,
  /<\/?system-reminder>/i,
  /<\/?(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|function_results|function_calls|budget)\b/i,
  /^\s*Caveat:/i,
  /Base directory for this skill:/i,
  /This session is being continued from a previous conversation/i,
  /^\s*#\s*claudeMd\b/im,
  /\[INTELLIGENCE\]/i,
];

/** True when `promptText` is harness-authored bookkeeping rather than something a user typed. */
export function isHarnessGenerated(promptText) {
  const text = typeof promptText === 'string' ? promptText : String(promptText ?? '');
  if (!text) return false;
  return HARNESS_GENERATED_PATTERNS.some((re) => re.test(text));
}

/**
 * The bash-portable EQUIVALENT of isHarnessGenerated(), for ground-ruvnet.sh — a hot, every-prompt
 * hook (see its own header on the 38s-regression bounded-read fix) that must not pay a `node` spawn
 * per prompt just for this check. This constant is exactly what ground-ruvnet.sh embeds as its own
 * `grep -qiE` literal (SOURCE OF TRUTH here — tests/unit/hook-input-harness.test.mjs parses
 * ground-ruvnet.sh's copy and asserts byte-identity, same idiom as ruvnet-gate1-pattern.mjs's own
 * copy-with-a-drift-test for Gate 1). Its relationship to HARNESS_GENERATED_PATTERNS above is
 * BEHAVIORAL parity only, not byte-identity: that is an array of independently-flagged regexes (one
 * uses the 'm' flag) with no single source ERE it could be copied from verbatim, so the same test
 * instead proves real `grep -qiE` against this string agrees with isHarnessGenerated() on
 * representative inputs — the same idiom ruvnet-gate1-pattern.test.mjs uses for ITS third,
 * non-identity assertion. POSIX `[[:space:]]` is used instead of `\s` and plain `(...)` instead of
 * `(?:...)` — GNU/PCRE extensions with no POSIX ERE guarantee — because this string must run under
 * whatever `grep` a user's shell resolves to, not only the one on the machine that wrote it.
 */
export const HARNESS_GENERATED_SHELL_PATTERN =
  '\\[Your previous response|\\[Request interrupted|</?system-reminder>|</?(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|function_results|function_calls|budget)\\b|^[[:space:]]*Caveat:|Base directory for this skill:|This session is being continued from a previous conversation|^[[:space:]]*#[[:space:]]*claudeMd\\b|\\[INTELLIGENCE\\]';

/** Arbitrary dotted-path lookup (e.g. "tool_input.file_path"); "" if any segment is missing. */
export function field(ev, dottedPath) {
  if (!ev || !dottedPath) return '';
  let cur = ev;
  for (const k of String(dottedPath).split('.')) {
    if (cur == null || typeof cur !== 'object') return '';
    cur = cur[k];
  }
  if (cur == null) return '';
  return typeof cur === 'string' ? cur : String(cur);
}
// ── Shell command classification ─────────────────────────────────────────────────────────────────
//
// WHY THIS IS A PARSER AND NOT A REGEX (2026-07-27, after issues #12, #13, #17, #41, #44 — four
// filed defects and one live capture, all in 13 days, all the SAME defect in two different files).
//
//   #12 (07-13)  matched a tool name in PROSE and in a different binary (`ruflo-source-patch`).
//   #13 (07-14)  a bash regex over the JSON payload truncated the command at the first quote.
//   #41 (07-24)  a `|` inside a quoted grep pattern read as a real shell separator.
//   #44 (07-26)  invocations nested in `bash -lc '…'`, backticks, and `"$( … )"` bypassed the gate.
//   #17 (07-17)  design-wall.sh, a DIFFERENT gate: `[[ $CMD == *"git commit"* ]]` fires on prose.
//                (The reporter said so verbatim in #17 and it was never acted on.)
//   live (07-27) design-wall.sh blocked a maintainer because the words "agentic-qe integration plan"
//                appeared inside a HEREDOC. Prose. Again.
//
// Every one of those fixes upgraded a pattern match over a FLAT STRING, and the next one arrived
// within days. The class does not live in any of those patterns; it lives in the decision to ask a
// string question about a structural fact. `ruflo memory search` is an invocation when `ruflo` is in
// EXECUTABLE POSITION and text when it is not, and no amount of masking, anchoring, or escaping
// makes a flat string able to tell those apart — the fifth patch would have failed the same way.
//
// THE INVARIANT, from here on: an enforcement gate classifies EXECUTABLE STRUCTURE, never a flat
// string. This module is the one classifier. There is deliberately no regex fallback path in any
// gate — a second path is exactly how this class survived four fixes.
//
// ── ARCHITECTURAL NOTE: THIS IS STILL THE WRONG BOUNDARY ─────────────────────────────────────────
// Read this before adding a sixth patch to it.
//
// A parser beats the four regexes that preceded it, and it is still GOVERNING AT AN UNSTRUCTURED
// BOUNDARY. The input is a shell command — a string a human or a model wrote, in a language with
// quoting, substitution, heredocs, aliases, functions and `eval` — and this file's job is to
// reconstruct the structure that the string only implies. Reconstruction is inference, inference has
// a residual error rate, and every one of #12/#13/#41/#44 plus the 07-27 heredoc misfire is a sample
// from it. Being right about all five is not the same as being right about the next one.
//
// rUv's own ecosystem does not do this. It governs where the structure is ALREADY EXPLICIT:
//   • ruvector/npm/packages/ruvector/bin/mcp-policy.js (ADR-256) decides by TOOL NAME over the MCP
//     tool registry — an allowlist with a default-deny posture, precedence DENY > ALLOW/PROFILE.
//     There is no string to parse: the caller already said which tool it wants, by name.
//   • cognitum-seed's src/cognitum-agent/src/mcp_tools.rs maps tool name → AuthClass over a declared
//     tool table, and `tool_auth_class()` returns `AuthClass::Paired` for an unknown name — an
//     explicit SAFE DEFAULT for the case this file has to guess at.
// Both are total functions over a finite, declared surface. Neither can be fooled by a quote.
//
// THE LONG-TERM FIX, recorded so it is not rediscovered a sixth time: move interface verification to
// the structured boundary — the tool-call surface, where the tool name and its arguments arrive as
// fields rather than as text to be re-derived — and shrink string handling to the minimum that the
// remaining raw-Bash surface genuinely requires. This file should get smaller over time, not larger.
// A new patch here is a signal to move the boundary, not to deepen the parser.
// Tracked as stuinfla/ruvnet-brain#48 and ADR-055 conflict-matrix finding F23. Both deliberately
// remain open until the structured boundary has executable migration tests, not merely this note.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
//
// WHAT IS A COMMAND, AND WHAT IS DATA:
//   COMMAND  simple commands split at `;` `&&` `||` `|` `&` newline and group boundaries; `$( … )`
//            and backticks (live at top level AND inside double quotes); process substitutions
//            `<( … )`; literal `sh -c` / `bash -lc` / `bash -ic` / `/bin/sh -c` payloads, recursively.
//   DATA     every quoted ARGUMENT, heredoc bodies, herestrings, `#` comments, single-quoted `$( … )`
//            (single quotes suppress substitution), and `$(( … ))` arithmetic.
//   UNKNOWN  a dynamic executable (`$TOOL foo`, `eval "$cmd"`, `bash -c "$cmd"`). The name is not in
//            the text, so there is nothing to classify: it is reported as NOT a managed invocation
//            and the gate fails open — #12's lesson, kept.

const SHELL_EXES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const NPX_WRAPPERS = new Set(['npx', 'bunx', 'pnpx']);
const MAX_DEPTH = 8;    // `bash -c 'bash -c "…"'` nests; hostile input must still terminate
const MAX_NODES = 256;  // and must not produce unbounded output

function baseName(p) { const i = p.lastIndexOf('/'); return i === -1 ? p : p.slice(i + 1); }

/** Skip a double-quoted region; `i` is the index just past the opening quote. Returns the index past its close. */
function skipDouble(src, i) {
  while (i < src.length) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length) { i += 2; continue; }
    if (c === '"') return i + 1;
    if (c === '`') { i = readBacktick(src, i).next; continue; }
    if (c === '$' && src[i + 1] === '(') { i = readParen(src, i + 2).next; continue; }
    i++;
  }
  return src.length;
}

/** Read a `$( … )` body; `start` is the index just past `$(`. Quote- and nesting-aware. */
function readParen(src, start) {
  let depth = 1;
  let i = start;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length) { i += 2; continue; }
    if (c === "'") { const e = src.indexOf("'", i + 1); i = e === -1 ? src.length : e + 1; continue; }
    if (c === '"') { i = skipDouble(src, i + 1); continue; }
    if (c === '`') { i = readBacktick(src, i).next; continue; }
    if (c === '(') { depth++; i++; continue; }
    if (c === ')') { depth--; if (depth === 0) return { body: src.slice(start, i), next: i + 1 }; i++; continue; }
    i++;
  }
  return { body: src.slice(start), next: src.length };
}

/** Read a backtick substitution; `i` is the index of the opening backtick. */
function readBacktick(src, i) {
  let j = i + 1;
  let body = '';
  while (j < src.length) {
    if (src[j] === '\\' && j + 1 < src.length && '$`\\'.includes(src[j + 1])) { body += src[j + 1]; j += 2; continue; }
    if (src[j] === '`') return { body, next: j + 1 };
    body += src[j]; j++;
  }
  return { body, next: src.length };
}

/** Skip `$(( … ))` arithmetic — not a command substitution, and its `<<` is not a heredoc. */
function readArith(src, i) {
  let depth = 0;
  let j = i + 1;
  while (j < src.length) {
    if (src[j] === '(') depth++;
    else if (src[j] === ')') { depth--; if (depth === 0) return { next: j + 1 }; }
    j++;
  }
  return { next: src.length };
}

/** Skip a heredoc body (DATA, never commands) and its terminator line. */
function skipHeredocBody(src, from, hd) {
  let i = from;
  while (i < src.length) {
    let eol = src.indexOf('\n', i);
    if (eol === -1) eol = src.length;
    const line = src.slice(i, eol);
    i = eol < src.length ? eol + 1 : src.length;
    if ((hd.strip ? line.replace(/^\t+/, '') : line) === hd.delim) break;
  }
  return i;
}

/**
 * Split ONE level of shell text into simple commands (each a word list) plus the source text of
 * every command substitution found in it. Words carry `dynamic` when any part of them came from an
 * expansion, because a word whose text is not fully known cannot be classified.
 */
function parseLevel(src) {
  const nodes = [];
  const subs = [];
  let words = [];
  let cur = null;
  const heredocQ = [];
  let i = 0;
  const n = src.length;

  const add = (t) => { if (!cur) cur = { text: '', dynamic: false }; cur.text += t; };
  const mark = () => { if (!cur) cur = { text: '', dynamic: false }; cur.dynamic = true; };
  const endWord = () => { if (cur) { words.push(cur); cur = null; } };
  const endNode = () => { endWord(); if (words.length) nodes.push(words); words = []; };

  while (i < n) {
    const ch = src[i];

    if (ch === '\\' && i + 1 < n) {                       // escape: the next byte is literal text
      if (src[i + 1] !== '\n') add(src[i + 1]);           // (a `\<newline>` is a line continuation)
      i += 2; continue;
    }

    if (ch === "'") {                                     // single quotes: literal, no escapes, no
      const e = src.indexOf("'", i + 1);                  // substitution — pure DATA
      const end = e === -1 ? n : e;
      add(src.slice(i + 1, end));
      i = end + 1; continue;
    }

    if (ch === '"') {                                     // double quotes: DATA, except substitutions
      i++;
      if (!cur) cur = { text: '', dynamic: false };
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n && '$`"\\\n'.includes(src[i + 1])) {
          if (src[i + 1] !== '\n') add(src[i + 1]);
          i += 2; continue;
        }
        if (c === '"') { i++; break; }
        if (c === '`') { const r = readBacktick(src, i); subs.push(r.body); mark(); i = r.next; continue; }
        if (c === '$' && src[i + 1] === '(' && src[i + 2] === '(') { mark(); i = readArith(src, i).next; continue; }
        if (c === '$' && src[i + 1] === '(') { const r = readParen(src, i + 2); subs.push(r.body); mark(); i = r.next; continue; }
        if (c === '$') { mark(); add('$'); i++; continue; }
        add(c); i++;
      }
      continue;
    }

    if (ch === '`') { const r = readBacktick(src, i); subs.push(r.body); mark(); i = r.next; continue; }
    if (ch === '$' && src[i + 1] === '(' && src[i + 2] === '(') { mark(); i = readArith(src, i).next; continue; }
    if (ch === '$' && src[i + 1] === '(') { const r = readParen(src, i + 2); subs.push(r.body); mark(); i = r.next; continue; }
    if (ch === '$') { mark(); add('$'); i++; continue; }

    if ((ch === '<' || ch === '>') && src[i + 1] === '(') {   // process substitution — a real command
      const r = readParen(src, i + 2);
      subs.push(r.body); endWord(); i = r.next; continue;
    }

    if (ch === '<' && src[i + 1] === '<' && src[i + 2] === '<') { endWord(); i += 3; continue; } // herestring: DATA

    if (ch === '<' && src[i + 1] === '<') {                   // heredoc: body is DATA, skipped whole
      let j = i + 2;
      let strip = false;
      if (src[j] === '-') { strip = true; j++; }
      while (j < n && (src[j] === ' ' || src[j] === '\t')) j++;
      let delim = '';
      while (j < n && !' \t\n;&|<>()'.includes(src[j])) {
        const c = src[j];
        if (c === "'" || c === '"') {
          const e = src.indexOf(c, j + 1);
          const end = e === -1 ? n : e;
          delim += src.slice(j + 1, end); j = end + 1; continue;
        }
        if (c === '\\' && j + 1 < n) { delim += src[j + 1]; j += 2; continue; }
        delim += c; j++;
      }
      endWord();
      if (delim) heredocQ.push({ delim, strip });
      i = j; continue;
    }

    if (ch === '<' || ch === '>') {                           // redirection: a word boundary
      endWord(); i++;
      if (src[i] === '>') i++;
      if (src[i] === '&') i++;
      continue;
    }

    if (ch === '#' && !cur && (i === 0 || ' \t\n;&|('.includes(src[i - 1]))) {  // comment: DATA
      const eol = src.indexOf('\n', i);
      i = eol === -1 ? n : eol; continue;
    }

    if (ch === ';') { endNode(); i++; continue; }
    if (ch === '&') { endNode(); i++; if (src[i] === '&') i++; continue; }
    if (ch === '|') { endNode(); i++; if (src[i] === '|') i++; continue; }
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') { endNode(); i++; continue; }
    if (ch === ' ' || ch === '\t') { endWord(); i++; continue; }

    if (ch === '\n') {
      endNode(); i++;
      while (heredocQ.length && i < n) i = skipHeredocBody(src, i, heredocQ.shift());
      continue;
    }

    add(ch); i++;
  }
  endNode();
  return { nodes, subs };
}

const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Every EXECUTABLE command node in `cmd`, recursively — the one question this module answers.
 *
 * Each node: { exe, argv, assigns, dynamic }. `argv[0]` is the executable as written; an argument
 * whose text is not fully known (it contained an expansion) is reported as `''`, never as a
 * half-word that could be mistaken for a literal token. `dynamic: true` means the EXECUTABLE itself
 * is unknown — the caller must fail open.
 */
/**
 * PAYLOAD — every field of a tool event that can carry code or a command, joined by newline.
 *
 * WHY THIS LIVES HERE (2026-07-27): hijack-ruvnet.sh built this same union with a `jq` expression,
 * behind `command -v jq >/dev/null 2>&1 || { exit 0; }`. On any machine WITHOUT jq that line
 * silently disabled the ENTIRE action-level interceptor — the product's central promise, gone, with
 * no notice to anyone. Reproduced live 2026-07-27: with jq on PATH the hook emits its advisory;
 * with jq removed from PATH it emits ABSOLUTELY NOTHING and exits 0.
 *
 * Silent-off is scored equal to crashing (DDD-0013, External-Signal invariant 6). node is guaranteed
 * in Claude Code's environment — verify-interface.sh:155 already depends on exactly that — so the
 * union moves into the shared parser, which is where the ACL says host-envelope knowledge belongs,
 * and the jq dependency disappears instead of being made conditional.
 */
/**
 * EMIT — build a PreToolUse response envelope. The second half of removing jq from hijack-ruvnet.sh:
 * the first jq call PARSED the event, this one BUILT the reply (`jq -n --arg ctx ... --arg dec ...`).
 * Removing only the parse half left the hook dying at the emit half with "jq: command not found" —
 * caught 2026-07-27 by running it under a PATH with jq genuinely absent instead of assuming one fix
 * covered both. JSON.stringify does the escaping jq's --arg was there for.
 */
export function preToolUseEnvelope(decision, additionalContext) {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      ...(decision ? { permissionDecision: String(decision) } : {}),
      additionalContext: String(additionalContext || ''),
    },
  }, null, 2);
}

export function payloadOf(ev) {
  const keys = ['content', 'file_text', 'new_string', 'old_string', 'command', 'code', 'file_path'];
  const out = [];
  for (const k of keys) {
    const v = field(ev, `tool_input.${k}`);
    if (typeof v === 'string' && v.length) out.push(v);
  }
  return out.join('\n');
}

export function commandNodes(cmd, depth = 0, acc = []) {
  if (typeof cmd !== 'string' || !cmd || depth > MAX_DEPTH || acc.length >= MAX_NODES) return acc;
  const { nodes, subs } = parseLevel(cmd);
  const payloads = [];

  for (const words of nodes) {
    if (acc.length >= MAX_NODES) break;
    let k = 0;
    const assigns = [];
    while (k < words.length && ASSIGN_RE.test(words[k].text)) { assigns.push(words[k].text); k++; }
    const rest = words.slice(k);
    if (!rest.length) continue;
    const node = {
      assigns,
      dynamic: rest[0].dynamic,
      exe: rest[0].dynamic ? '' : rest[0].text,
      argv: rest.map((w) => (w.dynamic ? '' : w.text)),
    };
    acc.push(node);

    // `sh -c '…'` / `bash -lc '…'`: the argument after a short-flag cluster ending in `c` is a
    // command string BY DEFINITION. If it is not literal it comes through as '' and is skipped —
    // `bash -c "$cmd"` has nothing to classify, so the gate fails open.
    if (!node.dynamic && SHELL_EXES.has(baseName(node.exe))) {
      for (let a = 1; a < node.argv.length; a++) {
        const w = node.argv[a];
        if (!w.startsWith('-')) break;
        if (/^-[A-Za-z]*c$/.test(w)) { if (node.argv[a + 1]) payloads.push(node.argv[a + 1]); break; }
      }
    }
  }

  for (const s of subs) commandNodes(s, depth + 1, acc);
  for (const p of payloads) commandNodes(p, depth + 1, acc);
  return acc;
}

/**
 * Does `cmd` invoke any of `tools` AS AN EXECUTABLE, anywhere — nested shells, substitutions and
 * all? Returns one entry per invocation: { tool, args }, where `args` is that node's own argument
 * list. Prose, comments, heredoc text, quoted arguments and dynamic executables return nothing.
 *
 * `npx`/`bunx`/`pnpx` wrappers are transparent, and a `@version` suffix is stripped — but ONLY at an
 * explicit `@`, so `ruflo-source-patch` is a different binary and not `ruflo` (issue #12).
 */
export function findInvocations(cmd, tools) {
  const want = new Set((Array.isArray(tools) ? tools : String(tools || '').split(',')).map((t) => t.trim()).filter(Boolean));
  const out = [];
  if (!want.size) return out;
  for (const node of commandNodes(cmd)) {
    if (node.dynamic || !node.argv.length) continue;
    let idx = 0;
    if (NPX_WRAPPERS.has(baseName(node.argv[0]))) {
      idx = 1;
      while (idx < node.argv.length && node.argv[idx].startsWith('-')) idx++;
      if (idx >= node.argv.length) continue;
    }
    let name = baseName(node.argv[idx]);
    const at = name.indexOf('@');
    if (at > 0) name = name.slice(0, at);
    if (!want.has(name)) continue;
    out.push({ tool: name, args: node.argv.slice(idx + 1) });
  }
  return out;
}

/** The findInvocations answer as TAB-separated lines (`tool<TAB>arg…`), one per invocation. */
export function invocationLines(cmd, tools) {
  const clean = (s) => String(s).replace(/[\t\r\n]/g, ' ');
  return findInvocations(cmd, tools)
    .map((inv) => [inv.tool, ...inv.args].map(clean).join('\t'))
    .join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────
// REALPATH BOTH SIDES, or every gate built on this parser FAILS OPEN.
//
// The old comparison was `path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)`. Those two
// are not the same kind of path: argv[1] is whatever the caller typed, symlinks and all, while node
// resolves a module URL THROUGH symlinks before it ever reaches import.meta.url. So a symlinked
// invocation — a link to the file, or the file reached through a symlinked directory, which is the
// shape a versioned spine generation actually has — compared a link path against a real path, decided
// it was not the entry point, and ran nothing. Measured live 2026-07-27:
//
//     $ printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git push --force"}}' | node link.mjs command
//     (empty)   exit 0
//
// Empty output, exit 0. Every gate in this repo reads that as "no command to inspect" and permits —
// so the whole PreToolUse wall could be walked past with a symlink. Resolving both sides through
// realpath is the entire fix; the import path is unaffected because a non-entry-point run still has
// argv[1] pointing at some other file.
function isMain() {
  try {
    return isDirectInvocation(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) {
  const which = process.argv[2] || '';
  // Issue #577: match unprompted-runtime's 1 MiB permitted hook payload ceiling so valid JSON
  // events up to 1 MiB parse cleanly without 64 KiB truncation or EPIPE.
  const raw = (await readStdinBounded({ maxBytes: 1048576 })).toString('utf8');
  const ev = parseHookEvent(raw);
  let out = '';
  if (which === 'tool_name') out = toolName(ev);
  else if (which === 'command') out = commandOf(ev);
  else if (which === 'field') out = field(ev, process.argv[3] || '');
  else if (which === 'invocations') out = invocationLines(commandOf(ev), process.argv[3] || '');
  else if (which === 'payload') out = payloadOf(ev);
  else if (which === 'emit') out = preToolUseEnvelope(process.argv[3], process.argv[4]);
  process.stdout.write(out);
  // ALWAYS exit 0: a parse miss is an empty string, never a crash the gate has to survive.
  process.exit(0);
}
