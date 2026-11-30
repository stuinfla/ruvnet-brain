import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../kb/forge-ask.mjs', () => ({ searchKb: vi.fn() }));
vi.mock('../../kb/forge-rerank.mjs', () => ({ rerankPairs: vi.fn() }));

import {
  clearNoviceTranslatorCache,
  diagnoseNoviceTranslatorGate,
  hasNoviceTranslatorStore,
  loadTargetRepoPassages,
  noviceTranslatorCandidates,
  queryNoviceTranslator,
  resolveNoviceDir,
  shouldUseNoviceTranslator,
} from '../../kb/novice-translator.mjs';
import {
  capRerankPool,
  cascadeRerankPool,
  discoverRepos,
  selectResults,
} from '../../kb/forge-ask-all.mjs';
import { storesAt } from '../../kb/store-root.mjs';
import { finalizeCard, makeCard, runAntiLeakageAudit } from '../../scripts/build-novice-translator.mjs';

function makeNoviceFixtureDir({ includeTargets = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'novice-tr-'));
  const cards = [
    {
      id: 'nv-ruvector-001',
      repo: 'ruvector',
      category: 'novice',
      path: 'NOVICE_CARD/ruvector/persistent-local-memory.md',
      title: 'Remember Things Across Sessions Locally Without a Cloud Database',
      text: '# Remember Things Across Sessions Locally\nPlain-English Answer: Save AI memories in a local file with VectorDB.',
      intents: ['remember facts across sessions', 'local embeddings without cloud database'],
      targetPaths: ['README.md', 'docs/guides/GETTING_STARTED.md', 'missing/file.md'],
      keywords: ['VectorDB', 'HNSW', 'persistent memory'],
    },
    {
      id: 'nv-ruflo-001',
      repo: 'ruflo',
      category: 'skeptical_value',
      path: 'NOVICE_CARD/ruflo/why-ruflo-over-subagents.md',
      title: 'Why Use Ruflo When My Coding Tool Already Has Subagents',
      text: '# Why Use Ruflo\nPlain-English Answer: Adds persistent AgentDB patterns, file claims, and SONA routing.',
      intents: ['why bother with ruflo when subagents already exist'],
      targetPaths: ['docs/compare.md'],
      keywords: ['AgentDB', 'SONA', 'swarm'],
    },
  ];
  fs.writeFileSync(path.join(dir, 'novice-translator.big.rvf'), 'placeholder-rvf');
  fs.writeFileSync(
    path.join(dir, 'novice-translator.passages.jsonl'),
    cards.map((c) => JSON.stringify(c)).join('\n') + '\n',
  );

  if (includeTargets) {
    fs.writeFileSync(path.join(dir, 'ruvector.big.rvf'), 'x');
    fs.writeFileSync(
      path.join(dir, 'ruvector.passages.jsonl'),
      [
        { id: 'v1', path: 'README.md', title: 'RuVector README', text: 'First chunk of RuVector README.' },
        { id: 'v2', path: 'README.md', title: 'RuVector README', text: 'Second chunk with VectorDB examples.' },
        { id: 'v3', path: 'docs/guides/GETTING_STARTED.md', title: 'Getting Started', text: 'Run npm install ruvector and open a local VectorDB.' },
      ].map((p) => JSON.stringify(p)).join('\n') + '\n',
    );
    fs.writeFileSync(path.join(dir, 'ruflo.big.rvf'), 'x');
    fs.writeFileSync(
      path.join(dir, 'ruflo.passages.jsonl'),
      JSON.stringify({ id: 'f1', path: 'docs/compare.md', title: 'Comparison', text: 'Comparison matrix for Ruflo.' }) + '\n',
    );
  }
  return dir;
}

describe('kb/novice-translator — plain-English translation lane', () => {
  beforeEach(() => {
    clearNoviceTranslatorCache();
  });

  it('resolves store directory with explicit noviceDir > KB_NOVICE_DIR > dir precedence', () => {
    const primary = makeNoviceFixtureDir();
    const override = makeNoviceFixtureDir({ includeTargets: false });
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novice-empty-'));

    expect(resolveNoviceDir(emptyDir, null, {})).toBeNull();
    expect(resolveNoviceDir(primary, null, {})).toBe(primary);
    expect(resolveNoviceDir(emptyDir, null, { KB_NOVICE_DIR: override })).toBe(override);
    expect(resolveNoviceDir(primary, override, { KB_NOVICE_DIR: emptyDir })).toBe(override);
    expect(hasNoviceTranslatorStore(primary)).toBe(true);
    expect(hasNoviceTranslatorStore(emptyDir)).toBe(false);
  });

  it('excludes novice-translator stores from repo discovery and storesAt()', () => {
    const dir = makeNoviceFixtureDir();
    expect(discoverRepos(dir)).toEqual(['ruflo', 'ruvector']);
    expect(storesAt(dir)).toEqual(['ruflo', 'ruvector']);
  });

  it('fires on plain-English and comparison queries while staying dark on truth-checks, code paths, and exact lookups', () => {
    expect(shouldUseNoviceTranslator('How do I remember things across sessions without running Postgres?')).toBe(true);
    expect(shouldUseNoviceTranslator('Why bother with Ruflo if my editor already has hooks and subagents?')).toBe(true);
    expect(shouldUseNoviceTranslator('Compare RuVector against pgvector and Pinecone for local AI search')).toBe(true);

    // Concrete paths, scoped packages, ADR numbers, Class.method(), hyphenated crate/pkg names, truth-check terms
    expect(shouldUseNoviceTranslator('Does crates/ruvector-rabitq compile today?')).toBe(false);
    expect(shouldUseNoviceTranslator('What does @claude-flow/cli implement?')).toBe(false);
    expect(shouldUseNoviceTranslator('Compare ADR-085 against actual source')).toBe(false);
    expect(shouldUseNoviceTranslator('How do I call RvfStore.query()?')).toBe(false);
    expect(shouldUseNoviceTranslator('Are any workspace members excluded or placeholder stubs?')).toBe(false);
    expect(shouldUseNoviceTranslator('How does ruvector-sona work?')).toBe(false);

    // Pool flags block translator except when _truthCard accompanies an explicit value/comparison framing
    expect(shouldUseNoviceTranslator('How does memory persistence work?', {
      pooledAll: [{ _exactIdentifier: { matched: true } }],
    })).toBe(false);
    expect(shouldUseNoviceTranslator('Does it build cleanly?', {
      pooledAll: [{ _truthCard: true }],
    })).toBe(false);
    expect(shouldUseNoviceTranslator('Why does Ruflo pay for itself vs hand-rolling subagents?', {
      pooledAll: [{ _truthCard: true }],
    })).toBe(true);
  });

  it('loads and joins chunked repo target passages from disk and warm memory without crashing on missing paths', () => {
    const dir = makeNoviceFixtureDir();
    const docs = loadTargetRepoPassages({
      dir,
      repo: 'ruvector',
      targetPaths: ['README.md', 'docs/guides/GETTING_STARTED.md', 'nonexistent/doc.md'],
    });
    expect(docs).toHaveLength(2);
    expect(docs[0].path).toBe('README.md');
    expect(docs[0].chunksJoined).toBe(2);
    expect(docs[0].fullText).toContain('First chunk of RuVector README.');
    expect(docs[0].fullText).toContain('Second chunk with VectorDB examples.');
    expect(docs[1].path).toBe('docs/guides/GETTING_STARTED.md');

    const warmDocs = loadTargetRepoPassages({
      dir,
      repo: 'ruvector',
      targetPaths: ['README.md'],
      warmPassages: [{ path: 'README.md', title: 'Warm README', text: 'Warm cached passage.' }],
    });
    expect(warmDocs[0].fullText).toBe('Warm cached passage.');
  });

  it('queries RVF store via HNSW, respects repo filters/maxDist, merges into pooledAll, and avoids duplicates', async () => {
    const dir = makeNoviceFixtureDir();
    const fakeRvfDb = {
      openReadonly: vi.fn(async () => ({
        query: vi.fn(async () => [
          { id: 'nv-ruflo-001', distance: 0.19 },
          { id: 'nv-ruvector-001', distance: 0.24 },
          { id: 'nv-too-far', distance: 0.55 },
        ]),
        close: vi.fn(async () => {}),
      })),
    };

    const filtered = await queryNoviceTranslator({
      dir,
      query: 'How do I remember things across sessions locally?',
      queryVec: new Float32Array(4),
      RvfDatabase: fakeRvfDb,
      repos: ['ruvector'],
      k: 2,
      maxDist: 0.44,
    });
    expect(filtered.cards.map((c) => c.id)).toEqual(['nv-ruvector-001']);

    const existingTarget = {
      repo: 'ruvector',
      path: 'README.md',
      title: 'RuVector README',
      text: 'Existing dense hit',
      fullText: 'Existing dense hit',
    };
    const out = await noviceTranslatorCandidates({
      dir,
      query: 'How do I remember things across sessions locally?',
      queryVec: new Float32Array(4),
      RvfDatabase: fakeRvfDb,
      repos: ['ruvector'],
      pooledAll: [existingTarget],
    });

    expect(out.matchedCards).toBe(1);
    expect(out.matchedTargets).toBe(2);
    // Existing dense target receives in-place provenance without duplication.
    expect(existingTarget._noviceTarget).toBe(true);
    expect(existingTarget._noviceSourceCardId).toBe('nv-ruvector-001');
    expect(existingTarget._noviceTargetOrder).toBe(0);
    // Returned candidates contain the novice card + the missing target doc (GETTING_STARTED.md).
    expect(out.candidates.map((c) => c.path)).toEqual([
      'NOVICE_CARD/ruvector/persistent-local-memory.md',
      'docs/guides/GETTING_STARTED.md',
    ]);
    expect(out.candidates.every((c) => c._lane === 'novice-translator')).toBe(true);
  });

  it('exempts novice-translator candidates from pool caps and boosts targets ONLY when the card is CE-confirmed', () => {
    const denseFiller = Array.from({ length: 12 }, (_, i) => ({
      repo: 'ruvector',
      path: `src/f-${i}.rs`,
      _lane: 'dense',
      _srcRank: i,
      bestDistance: 0.2 + i * 0.01,
    }));
    const noviceCard = {
      repo: 'ruvector',
      path: 'NOVICE_CARD/ruvector/persistent-local-memory.md',
      _lane: 'novice-translator',
      _noviceCard: true,
      _noviceId: 'nv-ruvector-001',
    };
    const noviceTarget = {
      repo: 'ruvector',
      path: 'docs/guides/GETTING_STARTED.md',
      _lane: 'novice-translator',
      _noviceTarget: true,
      _noviceSourceCardId: 'nv-ruvector-001',
      _noviceTargetOrder: 0,
    };

    const capped = capRerankPool([...denseFiller, noviceCard, noviceTarget], { limit: 4 });
    expect(capped.kept.some((c) => c._noviceCard)).toBe(true);
    expect(capped.kept.some((c) => c._noviceTarget)).toBe(true);

    const cascaded = cascadeRerankPool([...denseFiller, noviceCard, noviceTarget], {
      limit: 4,
      s1: [...denseFiller.map((_, i) => 5 - i), -2, -3],
    });
    expect(cascaded.kept.some((c) => c._noviceCard)).toBe(true);
    expect(cascaded.kept.some((c) => c._noviceTarget)).toBe(true);

    // Confirmed card (ceScore >= 2.0) lifts linked target (+6.0 for order 0) and caps synthetic cards to top-1.
    const confirmed = selectResults({
      query: 'How do I remember things across sessions locally?',
      ranked: [
        { repo: 'ruvector', path: 'NOVICE_CARD/ruvector/persistent-local-memory.md', title: 'Card 1', text: 'Card 1', ceScore: 8.5, _noviceCard: true, _noviceId: 'nv-ruvector-001' },
        { repo: 'ruvector', path: 'NOVICE_CARD/ruvector/second-card.md', title: 'Card 2', text: 'Card 2', ceScore: 7.5, _noviceCard: true, _noviceId: 'nv-ruvector-002' },
        { repo: 'ruvector', path: 'src/other.rs', title: 'Other', text: 'Other', ceScore: 4.0 },
        { repo: 'ruvector', path: 'docs/guides/GETTING_STARTED.md', title: 'Getting Started', text: 'VectorDB setup', ceScore: 2.2, _noviceTarget: true, _noviceSourceCardId: 'nv-ruvector-001', _noviceTargetOrder: 0 },
        { repo: 'ruvector', path: 'README.md', title: 'README', text: 'Overview', ceScore: 1.9, _noviceTarget: true, _noviceSourceCardId: 'nv-ruvector-002', _noviceTargetOrder: 0 },
      ],
      k: 4,
    });
    const promotedTarget = confirmed.results.find((r) => r.path === 'docs/guides/GETTING_STARTED.md');
    const secondTarget = confirmed.results.find((r) => r.path === 'README.md');
    expect(promotedTarget.noviceTargetBoosted).toBe(6.0);
    expect(secondTarget.noviceTargetBoosted).toBe(6.0);
    expect(confirmed.results.filter((r) => r._noviceCard)).toHaveLength(1);
    expect(confirmed.results.map((r) => r.path)).toEqual([
      'README.md',
      'NOVICE_CARD/ruvector/persistent-local-memory.md',
      'docs/guides/GETTING_STARTED.md',
      'src/other.rs',
    ]);

    // Unconfirmed card (ceScore < 0.5) gives ZERO lift to its linked target.
    const unconfirmed = selectResults({
      query: 'Unrelated question',
      ranked: [
        { repo: 'ruvector', path: 'NOVICE_CARD/ruvector/persistent-local-memory.md', title: 'Card', text: 'Card', ceScore: -1.2, _noviceCard: true, _noviceId: 'nv-ruvector-001' },
        { repo: 'ruvector', path: 'docs/guides/GETTING_STARTED.md', title: 'Getting Started', text: 'VectorDB setup', ceScore: 2.2, _noviceTarget: true, _noviceSourceCardId: 'nv-ruvector-001', _noviceTargetOrder: 0 },
      ],
      k: 6,
    });
    expect(unconfirmed.results[0].noviceTargetBoosted).toBeUndefined();
  });

  it('verifies anti-leakage audit detects verbatim leakage and passes on clean distinct cards', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-audit-'));
    const qFile = path.join(tmp, 'sample-q.json');
    fs.writeFileSync(qFile, JSON.stringify({
      questions: [
        { id: 'q1', query: 'How do I persist local vector memories across sessions without Postgres?' },
      ],
    }));

    const clean = runAntiLeakageAudit([{
      id: 'c1',
      title: 'Single-File Binary Container Architecture',
      intents: ['portable immutable database snapshot for robotics edge nodes'],
    }], [qFile]);
    expect(clean[0].zeroVerbatimLeakage).toBe(true);
    expect(clean[0].exactSubstringMatches).toBe(0);

    const leaked = runAntiLeakageAudit([{
      id: 'c2',
      title: 'How do I persist local vector memories across sessions without Postgres?',
      intents: ['persist local vector memories across sessions without postgres'],
    }], [qFile]);
    expect(leaked[0].zeroVerbatimLeakage).toBe(false);
    expect(leaked[0].exactSubstringMatches).toBeGreaterThan(0);
  });

  it('distinguishes value/prose scoped-pkg & config queries from exact symbol/truth-check lookups', () => {
    expect(diagnoseNoviceTranslatorGate('Why use @claude-flow/guidance instead of plain CLAUDE.md?')).toEqual({
      allowed: true,
      reason: 'allowed',
    });
    expect(diagnoseNoviceTranslatorGate('What does @claude-flow/cli implement?')).toEqual({
      allowed: false,
      reason: 'scoped_pkg',
    });

    expect(diagnoseNoviceTranslatorGate('Why use Ruflo over just a CLAUDE.md or settings.json?', {
      pooledAll: [{ _exactIdentifier: { matched: true } }],
    })).toEqual({
      allowed: true,
      reason: 'allowed',
    });

    expect(diagnoseNoviceTranslatorGate('Which is canonical: .swarm/memory.db or .swarm/agentdb-memory.db?', {
      pooledAll: [{ _exactIdentifier: { matched: true } }],
    })).toEqual({
      allowed: false,
      reason: 'pool_exact_identifier',
    });

    expect(diagnoseNoviceTranslatorGate('Why does getAgentDbPath choose sqlite?', {
      pooledAll: [{ _exactIdentifier: { matched: true } }],
    })).toEqual({
      allowed: false,
      reason: 'pool_exact_identifier',
    });
  });

  it('prefers curated cards over auto-derived capability cards and records multi-card target links', async () => {
    const dir = makeNoviceFixtureDir();
    const passagesPath = path.join(dir, 'novice-translator.passages.jsonl');
    const existing = fs.readFileSync(passagesPath, 'utf8');
    const capCard = {
      id: 'nv-auto-ruv-mem',
      repo: 'ruvector',
      category: 'capability',
      path: 'NOVICE_CARD/ruvector/pkg-mem.md',
      title: 'ruvector-mem: Plain-English Capability Guide',
      text: '# ruvector-mem\nPlain-English Answer: Memory crate.',
      intents: ['memory crate'],
      targetPaths: ['README.md'],
      keywords: ['ruvector-mem'],
    };
    fs.writeFileSync(passagesPath, `${existing}${JSON.stringify(capCard)}\n`);

    const fakeRvfDb = {
      openReadonly: vi.fn(async () => ({
        query: vi.fn(async () => [
          { id: 'nv-auto-ruv-mem', distance: 0.21 },
          { id: 'nv-ruvector-001', distance: 0.25 },
        ]),
        close: vi.fn(async () => {}),
      })),
    };

    const qRes = await queryNoviceTranslator({
      dir,
      query: 'How do I remember things across sessions locally?',
      queryVec: new Float32Array(4),
      RvfDatabase: fakeRvfDb,
      repos: ['ruvector'],
      k: 2,
      maxDist: 0.44,
    });
    expect(qRes.cards.map((c) => c.id)).toEqual(['nv-ruvector-001', 'nv-auto-ruv-mem']);

    const out = await noviceTranslatorCandidates({
      dir,
      query: 'How do I remember things across sessions locally?',
      queryVec: new Float32Array(4),
      RvfDatabase: fakeRvfDb,
      repos: ['ruvector'],
      pooledAll: [],
    });
    const sharedTarget = out.candidates.find((c) => c.path === 'README.md');
    expect(sharedTarget._noviceLinks.map((l) => l.cardId)).toEqual(['nv-ruvector-001', 'nv-auto-ruv-mem']);
  });

  it('applies gentle dense-aware lift under strong dense hits and aligns primary card to high-CE linked targets', () => {
    const garbageItem = {
      repo: 'ruvector',
      path: 'docs/offtopic.md',
      title: 'Garbage Target',
      text: 'Garbage',
      ceScore: -5.0,
      _noviceTarget: true,
      _noviceInjectedOnly: true,
      _noviceSourceCardId: 'c1',
      _noviceTargetOrder: 2,
      _noviceLinks: [{ cardId: 'c1', order: 2 }],
    };
    const strongDense = selectResults({
      query: 'How do I scale semantic search safely?',
      ranked: [
        { repo: 'ruvector', path: 'NOVICE_CARD/ruvector/c1.md', title: 'Card 1', text: 'Card 1', ceScore: 3.5, _noviceCard: true, _noviceId: 'c1', _noviceCategory: 'novice' },
        { repo: 'ruvector', path: 'docs/a.md', title: 'Dense A', text: 'Strong dense A', ceScore: 5.2 },
        { repo: 'ruvector', path: 'docs/b.md', title: 'Dense B', text: 'Strong dense B', ceScore: 4.1 },
        { repo: 'ruvector', path: 'crates/a/GROUND_TRUTH.md', title: 'Target Impl', text: 'Impl', ceScore: -1.0, _noviceTarget: true, _noviceInjectedOnly: true, _noviceSourceCardId: 'c1', _noviceTargetOrder: 0, _noviceLinks: [{ cardId: 'c1', order: 0 }] },
        garbageItem,
      ],
      k: 6,
    });
    const implTarget = strongDense.results.find((r) => r.path === 'crates/a/GROUND_TRUTH.md');
    expect(implTarget.noviceTargetBoosted).toBe(2.0);
    expect(garbageItem.noviceTargetBoosted).toBeUndefined();
    expect(strongDense.results.some((r) => r.path === 'docs/offtopic.md')).toBe(false);
    expect(strongDense.results.slice(0, 4).map((r) => r.path)).toContain('docs/a.md');
    expect(strongDense.results.slice(0, 4).map((r) => r.path)).toContain('docs/b.md');

    const aligned = selectResults({
      query: 'How do I recover after compaction?',
      ranked: [
        { repo: 'ruflo', path: 'NOVICE_CARD/ruflo/abstract.md', title: 'Abstract', text: 'Abstract', ceScore: 2.2, _noviceCard: true, _noviceId: 'c-abs', _noviceCategory: 'novice' },
        { repo: 'ruflo', path: 'NOVICE_CARD/ruflo/specific.md', title: 'Specific', text: 'Specific', ceScore: 0.4, _noviceCard: true, _noviceId: 'c-spec', _noviceCategory: 'skeptical_value' },
        { repo: 'ruflo', path: 'docs/abs-only.md', title: 'Abs Only', text: 'Weak', ceScore: -0.5, _noviceTarget: true, _noviceSourceCardId: 'c-abs', _noviceTargetOrder: 0, _noviceLinks: [{ cardId: 'c-abs', order: 0 }] },
        { repo: 'ruflo', path: 'v3/docs/adr/ADR-505.md', title: 'ADR-505', text: 'Compaction snapshot', ceScore: 6.4, _noviceTarget: true, _noviceInjectedOnly: true, _noviceSourceCardId: 'c-spec', _noviceTargetOrder: 0, _noviceLinks: [{ cardId: 'c-spec', order: 0 }] },
      ],
      k: 4,
    });
    expect(aligned.results.find((r) => r._noviceCard)?._noviceId).toBe('c-spec');
  });

  it('builds hybrid loose-prose + structured JSON cards with verified target roles', () => {
    const raw = makeCard({
      id: 'nv-test-001',
      repo: 'ruvector',
      category: 'novice',
      slug: 'hybrid-format',
      title: 'Store Vectors Locally Without Cloud Servers',
      capability: 'Embedded single-file RVF storage',
      plainEnglish: 'Keep vector indexes inside one local binary file with zero database daemons.',
      vsStatusQuo: 'External vector SaaS adds network hops and per-pod billing.',
      whatBreaksWithout: 'Agents lose memory across sessions or require Docker just to query.',
      intents: ['persist vector memories locally', 'avoid external vector servers'],
      whenToUse: 'Use rvf-runtime for local agent stores.',
      concreteSolution: 'crates/rvf/README.md and crates/rvf/GROUND_TRUTH.md.',
      boundaries: 'Single-writer file lock applies.',
      targetPaths: ['crates/rvf/GROUND_TRUTH.md', 'crates/rvf/src/lib.rs', 'crates/rvf/Cargo.toml', 'docs/ADR-001.md'],
      keyUnits: ['crates/rvf'],
      keywords: ['RVF', 'local', 'HNSW'],
    });
    const card = finalizeCard(raw, ['crates/rvf/GROUND_TRUTH.md', 'crates/rvf/src/lib.rs', 'crates/rvf/Cargo.toml']);
    expect(card.text).toContain('# Store Vectors Locally Without Cloud Servers');
    expect(card.text).toContain('## Why Not Just Stick With the Status Quo?');
    expect(card.text).toContain('## Everyday Needs Covered');
    expect(card.text).toContain('## Honest Scope & Boundaries');
    expect(card.text).toContain('## Structured Target Map (JSON)');
    const jsonMatch = card.text.match(/```json\n([\s\S]+?)\n```/);
    expect(jsonMatch).not.toBeNull();
    const parsed = JSON.parse(jsonMatch[1]);
    expect(parsed.cardId).toBe('nv-test-001');
    expect(parsed.verifiedTargets).toEqual([
      { path: 'crates/rvf/GROUND_TRUTH.md', role: 'implementation_truth' },
      { path: 'crates/rvf/src/lib.rs', role: 'source' },
      { path: 'crates/rvf/Cargo.toml', role: 'manifest' },
    ]);
  });
});
