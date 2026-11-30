// hook-input-antigravity.test.mjs — Issue #563: Antigravity native hook payloads must normalize as
// host:'antigravity' (never misclassified as 'grok'), preserve agent cwd independently of toolCall.args.Cwd,
// map conversationId -> session_id and toolCall -> tool_name/tool_input, and keep Claude/Codex/Grok intact.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ANTIGRAVITY_TOOL_ALIASES,
  canonicalToolName,
  commandOf,
  field,
  isAntigravityEvent,
  isGrokEvent,
  isWriteTool,
  normalizeHostEvent,
  normalizePayloadText,
  parseHookEvent,
  payloadOf,
  rawToolResponse,
  toolName,
} from '../../plugin/scripts/hook-input.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const HOOK_INPUT_CLI = path.join(ROOT, 'plugin', 'scripts', 'hook-input.mjs');
const FIX = (host, name) => JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'hook-payloads', host, `${name}.json`), 'utf8'),
).payload;

const henrikPreToolUse = () => ({
  conversationId: 'synthetic-conversation',
  workspacePaths: ['/tmp/synthetic-project'],
  cwd: '/tmp/synthetic-project',
  hookEventName: 'PreToolUse',
  toolCall: {
    id: 'synthetic-call',
    name: 'run_command',
    args: { CommandLine: 'printf "synthetic fixture"', Cwd: '/tmp/tool-cwd' },
  },
  stepIdx: 1,
});

describe('hook-input — Antigravity native hook payloads (issue #563)', () => {
  it('reproduces and fixes #563 PreToolUse run_command without misclassifying as Grok or overwriting cwd', () => {
    const raw = henrikPreToolUse();
    expect(isAntigravityEvent(raw)).toBe(true);
    expect(isGrokEvent(raw)).toBe(false);

    const ev = normalizeHostEvent(raw);
    expect(ev.host).toBe('antigravity');
    expect(ev.session_id).toBe('synthetic-conversation');
    expect(ev.hook_event_name).toBe('PreToolUse');
    expect(ev.cwd).toBe('/tmp/synthetic-project');
    expect(ev.tool_name).toBe('Bash');
    expect(ev.host_tool_name).toBe('run_command');
    expect(ev.tool_use_id).toBe('synthetic-call');
    expect(toolName(ev)).toBe('Bash');
    expect(commandOf(ev)).toBe('printf "synthetic fixture"');
    expect(field(ev, 'cwd')).toBe('/tmp/synthetic-project');
    expect(field(ev, 'tool_input.Cwd')).toBe('/tmp/tool-cwd');
    expect(ev.stepIdx).toBe(1);
    expect(ev.workspacePaths).toEqual(['/tmp/synthetic-project']);
    expect(ev.toolCall).toEqual(raw.toolCall);
    // Input object is not mutated.
    expect(raw.host).toBeUndefined();
    expect(raw.session_id).toBeUndefined();
  });

  it('detects and normalizes AGY payloads when hookEventName is omitted (public docs contract)', () => {
    const omittedWithCwd = henrikPreToolUse();
    delete omittedWithCwd.hookEventName;

    expect(isAntigravityEvent(omittedWithCwd)).toBe(true);
    expect(isGrokEvent(omittedWithCwd)).toBe(false);
    const ev1 = normalizeHostEvent(omittedWithCwd);
    expect(ev1.host).toBe('antigravity');
    expect(ev1.session_id).toBe('synthetic-conversation');
    expect(ev1.hook_event_name).toBeUndefined();
    expect(ev1.cwd).toBe('/tmp/synthetic-project');
    expect(toolName(ev1)).toBe('Bash');
    expect(commandOf(ev1)).toBe('printf "synthetic fixture"');

    // Public web example shape where both hookEventName and cwd may be omitted.
    const publicDocsShape = {
      conversationId: '4a2b9c8d-3e1f-4a5b-8c9d-1e2f3a4b5c6d',
      workspacePaths: ['/tmp/public-workspace'],
      transcriptPath: '/tmp/brain/4a2b9c8d/transcript.jsonl',
      toolCall: { name: 'run_command', args: { command: 'npm test' } },
      stepIdx: 2,
    };
    expect(isAntigravityEvent(publicDocsShape)).toBe(true);
    expect(isGrokEvent(publicDocsShape)).toBe(false);
    const ev2 = normalizeHostEvent(publicDocsShape);
    expect(ev2.host).toBe('antigravity');
    expect(ev2.session_id).toBe('4a2b9c8d-3e1f-4a5b-8c9d-1e2f3a4b5c6d');
    expect(ev2.cwd).toBeUndefined();
    expect(ev2.transcript_path).toBeUndefined();
    expect(ev2.transcriptPath).toBe('/tmp/brain/4a2b9c8d/transcript.jsonl');
    expect(toolName(ev2)).toBe('Bash');
    expect(commandOf(ev2)).toBe('npm test');
  });

  it('normalizes synthetic PreInvocation envelopes (with and without hookEventName)', () => {
    const base = {
      conversationId: 'synthetic-conversation',
      workspacePaths: ['/tmp/synthetic-project'],
      cwd: '/tmp/synthetic-project',
      lastUserInput: 'check the parser contract',
      stepIdx: 0,
    };
    for (const payload of [{ ...base, hookEventName: 'PreInvocation' }, base]) {
      expect(isAntigravityEvent(payload)).toBe(true);
      expect(isGrokEvent(payload)).toBe(false);
      const ev = normalizeHostEvent(payload);
      expect(ev.host).toBe('antigravity');
      expect(ev.session_id).toBe('synthetic-conversation');
      expect(ev.cwd).toBe('/tmp/synthetic-project');
      expect(ev.prompt).toBe('check the parser contract');
      expect(ev.lastUserInput).toBe('check the parser contract');
      expect(ev.hook_event_name).toBe(payload.hookEventName);
      expect(toolName(ev)).toBe('');
      expect(commandOf(ev)).toBe('');
    }
  });

  it('normalizes synthetic Stop envelopes without inventing stop_hook_active, last_assistant_message, or Claude transcript_path', () => {
    const stop = {
      conversationId: 'synthetic-conversation',
      workspacePaths: ['/tmp/synthetic-project'],
      cwd: '/tmp/synthetic-project',
      transcriptPath: '/tmp/brain/synthetic-conversation/.system_generated/logs/transcript_full.jsonl',
      hookEventName: 'Stop',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      executionNum: 2,
      continuationActive: true,
    };
    expect(isAntigravityEvent(stop)).toBe(true);
    expect(isGrokEvent(stop)).toBe(false);

    const ev = normalizeHostEvent(stop);
    expect(ev.host).toBe('antigravity');
    expect(ev.session_id).toBe('synthetic-conversation');
    expect(ev.hook_event_name).toBe('Stop');
    expect(ev.cwd).toBe('/tmp/synthetic-project');
    expect(ev.transcriptPath).toBe(stop.transcriptPath);
    expect(ev.transcript_path).toBeUndefined();
    expect(ev.stop_hook_active).toBeUndefined();
    expect(ev.last_assistant_message).toBeUndefined();
    expect(ev.terminationReason).toBe('NO_TOOL_CALL');
    expect(ev.fullyIdle).toBe(true);
    expect(ev.executionNum).toBe(2);
    expect(ev.continuationActive).toBe(true);

    // Even a minimal Stop payload with only conversationId + hookEventName must not fall through to Grok.
    const minimalStop = { conversationId: 'synthetic-conversation', hookEventName: 'Stop' };
    expect(isAntigravityEvent(minimalStop)).toBe(true);
    expect(isGrokEvent(minimalStop)).toBe(false);
    expect(normalizeHostEvent(minimalStop)).toMatchObject({
      host: 'antigravity',
      session_id: 'synthetic-conversation',
      hook_event_name: 'Stop',
    });

    // readStopHookInput() preserves Antigravity normalization and stdin provenance.
    const stopRead = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `import { readStopHookInput } from ${JSON.stringify(pathToFileURL(HOOK_INPUT_CLI).href)}; console.log(JSON.stringify(await readStopHookInput()));`],
      { input: JSON.stringify(stop), encoding: 'utf8', timeout: 10_000 },
    );
    expect(stopRead.status).toBe(0);
    expect(JSON.parse(stopRead.stdout)).toMatchObject({
      __source: 'stdin',
      host: 'antigravity',
      session_id: 'synthetic-conversation',
      hook_event_name: 'Stop',
      cwd: '/tmp/synthetic-project',
    });
  });

  it('normalizes AGY file-write and file-read tools (1.5.19 write_file/read_file/edit_file and IDE write_to_file/replace_file_content/view_file)', () => {
    expect(ANTIGRAVITY_TOOL_ALIASES).toMatchObject({
      run_command: 'Bash',
      view_file: 'Read',
      read_file: 'Read',
      write_file: 'Write',
      write_to_file: 'Write',
      edit_file: 'Edit',
      replace_file_content: 'Edit',
      multi_replace_file_content: 'MultiEdit',
    });

    const cases = [
      {
        call: { id: 'c1', name: 'write_file', args: { Path: '/tmp/synthetic-project/note.md', Content: 'line1\nline2\n', Overwrite: true } },
        wantTool: 'Write',
        wantWrite: true,
        wantInput: { file_path: '/tmp/synthetic-project/note.md', content: 'line1\nline2\n', Overwrite: true },
      },
      {
        call: { id: 'c2', name: 'write_to_file', args: { TargetFile: '/tmp/synthetic-project/a.js', CodeContent: 'export const x = 1;\n' } },
        wantTool: 'Write',
        wantWrite: true,
        wantInput: { file_path: '/tmp/synthetic-project/a.js', content: 'export const x = 1;\n' },
      },
      {
        call: { id: 'c3', name: 'replace_file_content', args: { TargetFile: '/tmp/synthetic-project/a.js', TargetContent: 'x = 1', ReplacementContent: 'x = 2' } },
        wantTool: 'Edit',
        wantWrite: true,
        wantInput: { file_path: '/tmp/synthetic-project/a.js', old_string: 'x = 1', new_string: 'x = 2' },
      },
      {
        call: { id: 'c4', name: 'multi_replace_file_content', args: { TargetFile: '/tmp/synthetic-project/a.js', ReplacementChunks: [{ TargetContent: 'a', ReplacementContent: 'b' }] } },
        wantTool: 'MultiEdit',
        wantWrite: true,
        wantInput: { file_path: '/tmp/synthetic-project/a.js' },
      },
      {
        call: { id: 'c5', name: 'edit_file', args: { Path: '/tmp/synthetic-project/a.js', Target: 'old', Replacement: 'new' } },
        wantTool: 'Edit',
        wantWrite: true,
        wantInput: { file_path: '/tmp/synthetic-project/a.js', old_string: 'old', new_string: 'new' },
      },
      {
        call: { id: 'c6', name: 'view_file', args: { AbsolutePath: '/tmp/synthetic-project/a.js' } },
        wantTool: 'Read',
        wantWrite: false,
        wantInput: { file_path: '/tmp/synthetic-project/a.js' },
      },
      {
        call: { id: 'c7', name: 'read_file', args: { Path: '/tmp/synthetic-project/a.js' } },
        wantTool: 'Read',
        wantWrite: false,
        wantInput: { file_path: '/tmp/synthetic-project/a.js' },
      },
    ];

    for (const c of cases) {
      expect(isWriteTool(c.call.name)).toBe(c.wantWrite);
      expect(canonicalToolName(c.call.name)).toBe(c.wantTool);
      const ev = normalizeHostEvent({
        conversationId: 'synthetic-conversation',
        cwd: '/tmp/synthetic-project',
        hookEventName: 'PreToolUse',
        toolCall: c.call,
        stepIdx: 24,
      });
      expect(ev.host).toBe('antigravity');
      expect(ev.tool_name).toBe(c.wantTool);
      expect(ev.host_tool_name).toBe(c.call.name);
      expect(ev.tool_use_id).toBe(c.call.id);
      expect(ev.tool_input).toMatchObject(c.wantInput);
    }

    // Unknown tool names pass through without setting host_tool_name.
    const mcpEv = normalizeHostEvent({
      conversationId: 'synthetic-conversation',
      cwd: '/tmp/synthetic-project',
      hookEventName: 'PreToolUse',
      toolCall: { id: 'c8', name: 'mcp__ruvnet_brain__search_ruvnet', args: { query: 'ruflo' } },
      stepIdx: 25,
    });
    expect(mcpEv.tool_name).toBe('mcp__ruvnet_brain__search_ruvnet');
    expect(mcpEv.host_tool_name).toBeUndefined();
  });

  it('retains PostToolUse errors without inventing tool_response on empty/absent error', () => {
    const failed = normalizeHostEvent({
      conversationId: 'synthetic-conversation',
      cwd: '/tmp/synthetic-project',
      hookEventName: 'PostToolUse',
      toolCall: { id: 'c1', name: 'run_command', args: { CommandLine: 'false' } },
      error: 'Exit status 1',
      stepIdx: 3,
    });
    expect(failed.tool_response).toEqual({ error: 'Exit status 1', is_error: true, isError: true });

    const okEmptyError = normalizeHostEvent({
      conversationId: 'synthetic-conversation',
      cwd: '/tmp/synthetic-project',
      hookEventName: 'PostToolUse',
      toolCall: { id: 'c2', name: 'write_file', args: { Path: '/tmp/synthetic-project/note.md', Content: 'hi', Overwrite: true } },
      error: '',
      stepIdx: 4,
    });
    expect(rawToolResponse(okEmptyError)).toBeNull();

    const nonStringError = normalizeHostEvent({
      conversationId: 'synthetic-conversation',
      cwd: '/tmp/synthetic-project',
      hookEventName: 'PostToolUse',
      toolCall: { id: 'c3', name: 'run_command', args: null },
      error: { message: 'structured failure' },
      stepIdx: 5,
    });
    expect(nonStringError.error).toEqual({ message: 'structured failure' });
    expect(rawToolResponse(nonStringError)).toBeNull();
    expect(toolName(nonStringError)).toBe('Bash');
    expect(commandOf(nonStringError)).toBe('');
  });

  it('normalizes via parseHookEvent, normalizePayloadText, and CLI invocation; places scalar metadata in 64 KiB prefix', () => {
    const rawJson = JSON.stringify(henrikPreToolUse());
    const parsed = parseHookEvent(rawJson);
    expect(parsed.host).toBe('antigravity');
    expect(parsed.session_id).toBe('synthetic-conversation');
    expect(toolName(parsed)).toBe('Bash');
    expect(commandOf(parsed)).toBe('printf "synthetic fixture"');
    expect(payloadOf(parsed)).toContain('printf "synthetic fixture"');

    const rewritten = JSON.parse(normalizePayloadText(rawJson));
    expect(rewritten.host).toBe('antigravity');
    expect(rewritten.session_id).toBe('synthetic-conversation');
    expect(rewritten.tool_name).toBe('Bash');

    // Large (>64 KiB) write_file payload keeps tool_name & file_path before large Content for prefix-bounded guards.
    const bigContent = 'x'.repeat(80 * 1024);
    const bigNormalized = normalizePayloadText(JSON.stringify({
      conversationId: 'synthetic-conversation',
      cwd: '/tmp/synthetic-project',
      hookEventName: 'PreToolUse',
      toolCall: {
        id: 'big-write',
        name: 'write_file',
        args: { Path: '/tmp/synthetic-project/big.mjs', Content: bigContent, Overwrite: true },
      },
      stepIdx: 5,
    }));
    const prefix = bigNormalized.slice(0, 65536);
    expect(prefix).toContain('"tool_name":"Write"');
    expect(prefix).toContain('"file_path":"/tmp/synthetic-project/big.mjs"');

    // Real CLI subprocess execution.
    for (const [args, expected] of [
      [['tool_name'], 'Bash'],
      [['command'], 'printf "synthetic fixture"'],
      [['field', 'session_id'], 'synthetic-conversation'],
      [['field', 'cwd'], '/tmp/synthetic-project'],
      [['field', 'host'], 'antigravity'],
    ]) {
      const r = spawnSync(process.execPath, [HOOK_INPUT_CLI, ...args], { input: rawJson, encoding: 'utf8', timeout: 10_000 });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(expected);
    }
  });

  it('is idempotent when called on an already-normalized AGY payload and leaves Claude/Codex/Grok untouched', () => {
    const first = normalizeHostEvent(henrikPreToolUse());
    expect(isAntigravityEvent(first)).toBe(true);
    expect(isGrokEvent(first)).toBe(false);
    const second = normalizeHostEvent(first);
    expect(second).toEqual(first);

    // Non-hook object with only conversationId is not misclassified as AGY or Grok.
    const bare = { conversationId: 'only-id' };
    expect(isAntigravityEvent(bare)).toBe(false);
    expect(isGrokEvent(bare)).toBe(false);
    expect(normalizeHostEvent(bare)).toBe(bare);

    // All existing Claude, Codex, and Grok payloads stay untouched in classification.
    for (const host of ['claude', 'codex']) {
      for (const f of fs.readdirSync(path.join(ROOT, 'tests', 'fixtures', 'hook-payloads', host))) {
        const p = FIX(host, f.replace(/\.json$/, ''));
        expect(isAntigravityEvent(p), `${host}/${f}`).toBe(false);
        expect(isGrokEvent(p), `${host}/${f}`).toBe(false);
        expect(normalizeHostEvent(p)).toBe(p);
      }
    }
    for (const host of ['grok', 'grok-1.0.50']) {
      for (const f of fs.readdirSync(path.join(ROOT, 'tests', 'fixtures', 'hook-payloads', host))) {
        const p = FIX(host, f.replace(/\.json$/, ''));
        expect(isAntigravityEvent(p), `${host}/${f}`).toBe(false);
        expect(isGrokEvent(p), `${host}/${f}`).toBe(true);
        expect(normalizeHostEvent(p).host).toBe('grok');
      }
    }
  });
});
