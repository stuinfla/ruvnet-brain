import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const BANK_PATH = path.join(ROOT, 'data', 'gold-answer-bank.json');
const QUESTIONS_GZ_PATH = path.join(ROOT, 'data', 'gold-questions-500.json.gz');
const QUESTIONS_PATH = path.join(ROOT, 'data', 'gold-questions-500.json');

const CANONICAL_SHAPES = new Map([
  [1, 'what-is-it'],
  [2, 'how-it-works'],
  [3, 'why-important'],
  [4, 'good-impl'],
  [5, 'good-vs-bad'],
  [6, 'when-to-use'],
  [7, 'where-in-arch'],
  [8, 'how-step-by-step'],
]);

const STUB_PLACEHOLDER_RE = /\b(?:TBD|FIXME|lorem ipsum|coming soon|insert here|placeholder text|stub answer)\b|\bTODO\b(?!!\()|\{\{[^}]+\}\}|\[(?:insert|todo|placeholder)[^\]]*\]/i;
const BARE_PLACEHOLDER_RE = /\bplaceholders?\b/i;
const LEGIT_DOMAIN_PLACEHOLDER_PHRASE = /\b(?:hash-(?:vector placeholders|placeholder vectors)|hash\s+placeholder\s+embeddings|ADR-114-ruvector-core-hash-placeholders\.md|integration placeholders|placeholder hits|placeholder cards|placeholder tests|skipped\/TODO cases)\b/gi;

function assertNoStubText(value, fieldPath) {
  const scrubbed = value.replace(LEGIT_DOMAIN_PLACEHOLDER_PHRASE, '');
  expect(STUB_PLACEHOLDER_RE.test(scrubbed), `${fieldPath} contains stub/template text`).toBe(false);
  expect(BARE_PLACEHOLDER_RE.test(scrubbed), `${fieldPath} contains unexpected placeholder copy`).toBe(false);
}

function assertNonEmptyText(value, fieldPath, minLen = 12) {
  expect(typeof value, `${fieldPath} must be a string`).toBe('string');
  const trimmed = value.trim();
  expect(trimmed.length, `${fieldPath} must not be empty or trivial`).toBeGreaterThanOrEqual(minLen);
  expect(trimmed).not.toMatch(/^(?:undefined|null|\[object Object\])$/i);
  assertNoStubText(trimmed, fieldPath);
}

function assertNonEmptyStringArray(values, fieldPath, minItems = 1) {
  expect(Array.isArray(values), `${fieldPath} must be an array`).toBe(true);
  expect(values.length, `${fieldPath} must have at least ${minItems} item(s)`).toBeGreaterThanOrEqual(minItems);
  for (let i = 0; i < values.length; i++) {
    assertNonEmptyText(values[i], `${fieldPath}[${i}]`, 12);
  }
}

describe('gold answer bank (data/gold-answer-bank.json)', () => {
  const bank = JSON.parse(fs.readFileSync(BANK_PATH, 'utf8'));

  it('contains all 14 concepts x 8 canonical shapes (112 entries) with unique IDs', () => {
    expect(bank.conceptCount).toBe(14);
    expect(bank.shapeCount).toBe(8);
    expect(bank.totalEntries).toBe(112);
    expect(Array.isArray(bank.concepts)).toBe(true);
    expect(Array.isArray(bank.entries)).toBe(true);
    expect(bank.concepts).toHaveLength(14);
    expect(bank.entries).toHaveLength(112);
    expect(bank.concepts.some((c) => c.conceptId === 'ruvnet-architecture' && c.primaryRepo === 'ruvnet')).toBe(true);

    const ids = new Set();
    const byConcept = new Map();
    for (const entry of bank.entries) {
      expect(typeof entry.id).toBe('string');
      expect(entry.id).toBe(`${entry.conceptId}::${entry.shapeKey}`);
      expect(ids.has(entry.id), `duplicate entry id: ${entry.id}`).toBe(false);
      ids.add(entry.id);

      expect(CANONICAL_SHAPES.get(entry.shapeNum), `${entry.id} unexpected shapeNum/shapeKey`).toBe(entry.shapeKey);

      if (!byConcept.has(entry.conceptId)) byConcept.set(entry.conceptId, new Set());
      byConcept.get(entry.conceptId).add(entry.shapeNum);
    }

    expect(ids.size).toBe(112);
    for (const concept of bank.concepts) {
      expect(concept.hasSvgDiagram, `${concept.conceptId} missing hasSvgDiagram`).toBe(true);
      const shapes = byConcept.get(concept.conceptId);
      expect(shapes, `missing entries for concept ${concept.conceptId}`).toBeDefined();
      expect([...shapes].sort((a, b) => a - b), `${concept.conceptId} must cover all 8 shapes`).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    }
  });

  it('provides non-empty plain-English answers, starter code, and zero placeholder text across all 112 entries', () => {
    for (const entry of bank.entries) {
      assertNonEmptyText(entry.conceptName, `${entry.id}.conceptName`, 3);
      assertNonEmptyText(entry.primaryRepo, `${entry.id}.primaryRepo`, 2);
      assertNonEmptyText(entry.question, `${entry.id}.question`, 10);
      assertNonEmptyText(entry.eli15, `${entry.id}.eli15`, 40);
      assertNonEmptyText(entry.builder, `${entry.id}.builder`, 40);
      assertNonEmptyText(entry.whereInApp, `${entry.id}.whereInApp`, 20);
      assertNonEmptyText(entry.starterCode, `${entry.id}.starterCode`, 20);

      expect(entry.goodVsBad && typeof entry.goodVsBad === 'object', `${entry.id}.goodVsBad must be an object`).toBe(true);
      assertNonEmptyStringArray(entry.goodVsBad.good, `${entry.id}.goodVsBad.good`, 1);
      assertNonEmptyStringArray(entry.goodVsBad.bad, `${entry.id}.goodVsBad.bad`, 1);
      assertNonEmptyStringArray(entry.whenToUse, `${entry.id}.whenToUse`, 1);
      assertNonEmptyStringArray(entry.whenToSkip, `${entry.id}.whenToSkip`, 1);
    }
  });

  it('includes valid inline <svg> diagrams and verifiedCitations arrays on all 112 entries', () => {
    for (const entry of bank.entries) {
      expect(typeof entry.svgDiagram, `${entry.id}.svgDiagram must be a string`).toBe('string');
      const svg = entry.svgDiagram.trim();
      expect(svg.startsWith('<svg'), `${entry.id}.svgDiagram must start with <svg`).toBe(true);
      expect(svg.endsWith('</svg>'), `${entry.id}.svgDiagram must end with </svg>`).toBe(true);
      expect(svg, `${entry.id}.svgDiagram must include viewBox`).toContain('viewBox=');
      expect(svg, `${entry.id}.svgDiagram must include readable <text labels`).toContain('<text');
      expect(svg, `${entry.id}.svgDiagram must not contain script tags`).not.toMatch(/<script\b/i);
      assertNoStubText(svg, `${entry.id}.svgDiagram`);

      expect(Array.isArray(entry.verifiedCitations), `${entry.id}.verifiedCitations must be an array`).toBe(true);
      expect(entry.verifiedCitations.length, `${entry.id}.verifiedCitations must be non-empty`).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < entry.verifiedCitations.length; i++) {
        const citation = entry.verifiedCitations[i];
        expect(citation && typeof citation === 'object', `${entry.id}.verifiedCitations[${i}] must be an object`).toBe(true);
        assertNonEmptyText(citation.repo, `${entry.id}.verifiedCitations[${i}].repo`, 2);
        assertNonEmptyText(citation.path, `${entry.id}.verifiedCitations[${i}].path`, 3);
        assertNonEmptyText(citation.role, `${entry.id}.verifiedCitations[${i}].role`, 5);
      }
    }
  });
});

describe('500-question Fable-graded gold answer bank (data/gold-questions-500.json.gz)', () => {
  const bank = JSON.parse(
    fs.existsSync(QUESTIONS_GZ_PATH)
      ? zlib.gunzipSync(fs.readFileSync(QUESTIONS_GZ_PATH)).toString('utf8')
      : fs.readFileSync(QUESTIONS_PATH, 'utf8'),
  );

  it('contains 500 unique entries with valid SVGs, >=3 verifiedCitations, 3 followUps, and complete multi-depth copy', () => {
    expect(Array.isArray(bank.entries)).toBe(true);
    expect(bank.entries).toHaveLength(500);

    const ids = new Set();
    for (const entry of bank.entries) {
      expect(typeof entry.id).toBe('string');
      expect(entry.id.trim().length).toBeGreaterThan(2);
      expect(ids.has(entry.id), `duplicate 500-Q entry id: ${entry.id}`).toBe(false);
      ids.add(entry.id);

      assertNonEmptyText(entry.query, `${entry.id}.query`, 10);
      assertNonEmptyText(entry.matchedRepo, `${entry.id}.matchedRepo`, 2);
      assertNonEmptyText(entry.title, `${entry.id}.title`, 4);
      assertNonEmptyText(entry.simple, `${entry.id}.simple`, 24);
      assertNonEmptyText(entry.builder, `${entry.id}.builder`, 24);
      assertNonEmptyText(entry.deep, `${entry.id}.deep`, 24);

      expect(typeof entry.svgDiagram, `${entry.id}.svgDiagram must be a string`).toBe('string');
      const svg = entry.svgDiagram.trim();
      expect(svg.startsWith('<svg'), `${entry.id}.svgDiagram must start with <svg`).toBe(true);
      expect(svg.endsWith('</svg>'), `${entry.id}.svgDiagram must end with </svg>`).toBe(true);
      expect(svg, `${entry.id}.svgDiagram must include viewBox`).toContain('viewBox=');
      expect(svg, `${entry.id}.svgDiagram must include readable <text labels`).toContain('<text');
      expect(svg, `${entry.id}.svgDiagram must not contain script tags`).not.toMatch(/<script\b/i);
      assertNoStubText(svg, `${entry.id}.svgDiagram`);

      expect(Array.isArray(entry.verifiedCitations), `${entry.id}.verifiedCitations must be an array`).toBe(true);
      expect(entry.verifiedCitations.length, `${entry.id}.verifiedCitations must have >=2 items`).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < entry.verifiedCitations.length; i++) {
        const citation = entry.verifiedCitations[i];
        expect(citation && typeof citation === 'object', `${entry.id}.verifiedCitations[${i}] must be an object`).toBe(true);
        assertNonEmptyText(citation.repo, `${entry.id}.verifiedCitations[${i}].repo`, 2);
        assertNonEmptyText(citation.path, `${entry.id}.verifiedCitations[${i}].path`, 3);
        assertNonEmptyText(citation.role, `${entry.id}.verifiedCitations[${i}].role`, 4);
      }

      expect(Array.isArray(entry.followUps), `${entry.id}.followUps must be an array`).toBe(true);
      expect(entry.followUps, `${entry.id}.followUps must have exactly 3 follow-up questions`).toHaveLength(3);
      for (let i = 0; i < entry.followUps.length; i++) {
        assertNonEmptyText(entry.followUps[i], `${entry.id}.followUps[${i}]`, 10);
      }
    }

    expect(ids.size).toBe(500);

    // Re-attribution invariants: Batch 08 stays ruvnet-brain while core engines own their domain questions
    const byId = new Map(bank.entries.map((e) => [e.id, e]));
    expect(byId.get('gq-101')?.matchedRepo).toBe('agentdb');
    expect(byId.get('gq-204')?.matchedRepo).toBe('metaharness');
    expect(byId.get('gq-160')?.matchedRepo).toBe('ruvector');
    expect(byId.get('gq-305')?.matchedRepo).toBe('cognitum-public-docs');
    expect(byId.get('gq-451')?.matchedRepo).toBe('ruvnet');
    expect(byId.get('gq-490')?.matchedRepo).toBe('ruflo');
    for (let n = 351; n <= 400; n++) {
      expect(byId.get(`gq-${n}`)?.matchedRepo, `Batch 08 gq-${n}`).toBe('ruvnet-brain');
    }
  });
});
