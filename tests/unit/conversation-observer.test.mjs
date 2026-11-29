import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { observeConversationTurn, observerPolicyForDial } from '../../plugin/scripts/conversation-observer.mjs';
import { formatAdvisory } from '../../plugin/scripts/capacity-aware-parallel-work.mjs';

describe('conversation-observer (hardened proactive multi-turn observer)', () => {
  it('stays silent on Turn 1 and fires on Turn 2 when cross-turn AI/RuvNet signals converge', () => {
    const t1 = observeConversationTurn({
      prompt: 'We are building a semantic search RAG pipeline over 500k document embeddings.',
    });
    expect(t1.suggest).toBe(false);
    expect(t1.reason).toBe('building-context');

    const t2 = observeConversationTurn({
      prompt: 'The hosted vector database bill is getting huge and repeated queries have high latency.',
      state: t1.state,
    });
    expect(t2.suggest).toBe(true);
    expect(t2.reason).toBe('pattern:conv-vector-scale');
    expect(t2.candidate.channel).toBe('advocacy');
    expect(t2.candidate.effect).toBe('advisory');
    expect(t2.candidate.severity).toBe('normal');
    expect(t2.candidate.copy).toContain('RuVector');
    expect(t2.candidate.copy).toContain('http://127.0.0.1:7411/#atlas?concept=memory');
    expect(t2.candidate.copy).toContain('Next step:');
    expect(t2.candidate.copy).toContain('Undo/dismiss:');
  });

  it('respects the 3-bucket Proactivity setting (off / low / high + legacy 0-5) and cross-host project carryover', () => {
    expect(observerPolicyForDial('off')).toMatchObject({ tier: 'off', enabled: false });
    expect(observerPolicyForDial(0)).toMatchObject({ tier: 'off', enabled: false });
    expect(observerPolicyForDial(1)).toMatchObject({ tier: 'off', enabled: false });
    expect(observerPolicyForDial('low')).toMatchObject({ tier: 'low', enabled: true, cooldownTurns: 5, maxOffersPerSession: 1 });
    expect(observerPolicyForDial(3)).toMatchObject({ tier: 'low', enabled: true, cooldownTurns: 5, maxOffersPerSession: 1 });
    expect(observerPolicyForDial('high')).toMatchObject({ tier: 'high', enabled: true, cooldownTurns: 2, maxOffersPerSession: 2 });
    expect(observerPolicyForDial(5)).toMatchObject({ tier: 'high', enabled: true, cooldownTurns: 2, maxOffersPerSession: 2 });

    // 'off' stays 100% silent even on strong 2-turn signal
    const d1 = observeConversationTurn({ prompt: 'We are building a semantic search RAG pipeline over 500k embeddings.', advocacyLevel: 'off' });
    const d2 = observeConversationTurn({ prompt: 'The hosted vector database bill is huge with high latency.', state: d1.state, advocacyLevel: 'off' });
    expect(d2.suggest).toBe(false);
    expect(d2.reason).toBe('dial-silent');

    // Cross-host continuity: Host A (Claude) logs Turn 1 into projectState; Host B (Antigravity) starts fresh session on Turn 2
    const hostA = observeConversationTurn({ prompt: 'We have several coding agents working in parallel on this repo.' });
    const hostB = observeConversationTurn({
      prompt: 'They keep hitting drift and overwriting each other during handoffs.',
      state: null,
      projectState: hostA.projectState,
      advocacyLevel: 'low',
    });
    expect(hostB.suggest).toBe(true);
    expect(hostB.reason).toBe('pattern:conv-agent-coordination');
    expect(hostB.candidate.copy).toContain('http://127.0.0.1:7411/#atlas?concept=teamwork');

    // Capacity advisory includes optional Ruflo offer at low/high and omits it at off
    const rec = { tier: 'normal', totalAgents: 6, workers: 5, runtimeCapKnown: false };
    expect(formatAdvisory(rec, '16 cores, 128 GB RAM', { advocacyLevel: 'high' })).toContain('Optional RuvNet orchestration offer');
    expect(formatAdvisory(rec, '16 cores, 128 GB RAM', { advocacyLevel: 'off' })).not.toContain('Optional RuvNet orchestration offer');
  });

  it('never stores raw user prompts or secrets in state (only closed-vocabulary tags)', () => {
    const secret = 'sk-live-SUPER_SECRET_TOKEN_99999';
    const t1 = observeConversationTurn({
      prompt: `Our semantic search RAG pipeline uses key ${secret} with high latency.`,
    });
    const serialized = JSON.stringify(t1.state);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('SUPER_SECRET');
    expect(t1.state.turns[0].tags).toContain('A:conv-vector-scale');
    expect(t1.state.turns[0].tags).toContain('B:conv-vector-scale');
  });

  it('stays silent on ordinary non-RuvNet work (Express cookies, Postgres workers, CSS formatting)', () => {
    const e1 = observeConversationTurn({ prompt: 'Configure Express login session cookies in our web app.' });
    const e2 = observeConversationTurn({ prompt: 'How do we persist the login session cookie across browser restarts?', state: e1.state });
    expect(e2.suggest).toBe(false);

    const p1 = observeConversationTurn({ prompt: 'Our BullMQ background worker processes Postgres rows.' });
    const p2 = observeConversationTurn({ prompt: 'Two workers hit a row lock conflict during sync.', state: p1.state });
    expect(p2.suggest).toBe(false);

    // Turn 1 architectural, Turn 2 unrelated CSS -> must NOT bleed!
    const v1 = observeConversationTurn({ prompt: 'Our vector search embeddings have high latency on repeated queries.' });
    const v2 = observeConversationTurn({ prompt: 'Can we center the CSS header logo?', state: v1.state });
    expect(v2.suggest).toBe(false);
    expect(v2.reason).toBe('current-turn-unrelated');
  });

  it('enforces session cap, cooldown, dedup, harness guard, and malformed-state resilience', () => {
    // Session cap respected
    const s1 = observeConversationTurn({ prompt: 'We have several coding agents working in parallel.' });
    const s2 = observeConversationTurn({
      prompt: 'They keep hitting drift and overwriting each other during handoffs.',
      state: s1.state,
      sessionAlreadyOffered: true,
    });
    expect(s2.suggest).toBe(false);
    expect(s2.reason).toBe('session-cap-reached');

    // Harness-generated payloads rejected
    const h1 = observeConversationTurn({ prompt: '<system-reminder>multi-agent drift coordination</system-reminder>' });
    expect(h1.suggest).toBe(false);
    expect(h1.reason).toBe('trivial-or-harness');

    // Malformed state with null entries never throws
    const m1 = observeConversationTurn({
      prompt: 'We are building a semantic search pipeline.',
      state: { turnCount: 1, turns: [null, { turn: 1, tags: [123] }] },
    });
    expect(m1.suggest).toBe(false);
  });

  it('emits valid ADR-040 advocacy candidate JSON via CLI stdin and stores zero plaintext secrets on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-obs-test-'));
    const script = path.resolve(process.cwd(), 'plugin/scripts/conversation-observer.mjs');
    const env = { ...process.env, RUVNET_BRAIN_STATE_DIR: tmpDir, RUVNET_EMIT_CANDIDATES: '1' };
    try {
      const out1 = execFileSync(process.execPath, [script], {
        input: JSON.stringify({ session_id: 'sess-hardened', prompt: 'Our AI agent session keeps forgetting architectural decisions after context compaction (key=sk-secret-123).' }),
        env,
        encoding: 'utf8',
      });
      expect(out1.trim()).toBe('');

      const out2 = execFileSync(process.execPath, [script], {
        input: JSON.stringify({ session_id: 'sess-hardened', prompt: 'How do we persist project state so the next coding session remembers our lessons?' }),
        env,
        encoding: 'utf8',
      });
      const cand = JSON.parse(out2.trim());
      expect(cand.channel).toBe('advocacy');
      expect(cand.effect).toBe('advisory');
      expect(cand.severity).toBe('normal');
      expect(cand.findingId).toBe('conversation-observer:session-memory');

      // Verify persisted state file contains ZERO raw secret text
      const files = fs.readdirSync(path.join(tmpDir, 'conversation-observer'));
      const saved = fs.readFileSync(path.join(tmpDir, 'conversation-observer', files[0]), 'utf8');
      expect(saved).not.toContain('sk-secret-123');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
