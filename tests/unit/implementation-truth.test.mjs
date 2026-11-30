import { describe, expect, it } from 'vitest';
import { selectResults } from '../../kb/forge-ask-all.mjs';
import { answerFromCards } from '../../kb/card-lane.mjs';
import { groundedToolResult } from '../../kb/grounded-response.mjs';
import fs from 'node:fs';
import os from 'node:os';
import {
  assessImplementation,
  groundTruthPrecedenceNotice,
  implementationNotice,
  requiresImplementationProof,
} from '../../kb/implementation-evidence.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const KB = path.join(ROOT, 'kb');

function ranked(kind, path_, text, score = 8) {
  return [{
    repo: 'fictional-ruv-project',
    kind,
    path: path_,
    title: 'Plausible capability',
    fullText: text,
    text,
    ceScore: score,
    bestDistance: 0.1,
  }];
}

describe('implementation truth gate — design intent is never built-state proof', () => {
  it.each([2.757, null])('acknowledges retrieved source without proof at relevance %s', (score) => {
    const out = assessImplementation(
      'In Ruflo source which functions implement autopilot progress persistence task completion detection and re-engagement after a blocked or interrupted coding session?',
      [{
        ...ranked('source', 'v3/@claude-flow/cli/src/commands/autopilot.ts',
          '// Classification fixture, not a capability claim.', score)[0],
        repo: 'ruflo',
      }],
    );
    expect(out.results[0].evidenceClass).toBe('implementation');
    expect(out.implementation).toMatchObject({
      required: true,
      verdict: 'unproven',
      implementationSources: [],
      retrievedImplementationSources: ['ruflo/v3/@claude-flow/cli/src/commands/autopilot.ts'],
      unprovenReason: 'insufficient-relevance',
    });
    const notice = implementationNotice(out.implementation);
    expect(notice).toMatch(/source or manifest was retrieved/i);
    expect(notice).toMatch(/relevance.*proof threshold/i);
    expect(notice).not.toMatch(/contains no implementation-bearing/);
    expect(notice).toMatch(/Do not tell the user.*built, shipped, implemented/s);
  });

  it('preserves the implementation proof threshold at exactly 4', () => {
    const out = selectResults({
      query: 'Does this project implement orbital deployment?',
      ranked: ranked('source', 'src/orbital_deployment.rs', 'pub struct OrbitalDeployment;', 4),
    });
    expect(out.implementation).toMatchObject({
      verdict: 'proven',
      implementationSources: ['fictional-ruv-project/src/orbital_deployment.rs'],
      unprovenReason: null,
    });
    expect(implementationNotice(out.implementation)).toMatch(/IMPLEMENTATION EVIDENCE: PROVEN/);
  });

  it('distinguishes documentation-only retrieval from low-relevance source', () => {
    const out = selectResults({
      query: 'Does this project implement orbital deployment?',
      ranked: ranked('doc', 'README.md', 'Orbital deployment design documentation.', 8),
    });
    expect(out.implementation).toMatchObject({
      verdict: 'unproven',
      implementationSources: [],
      retrievedImplementationSources: [],
      unprovenReason: 'no-implementation-source',
    });
    expect(implementationNotice(out.implementation)).toMatch(/contains no implementation-bearing source or manifest/);
  });

  it('marks a strong Proposed ADR hit unproven for a built-state question', () => {
    const out = selectResults({
      query: 'Did Reuven build and ship autonomous orbital deployment in this project?',
      ranked: ranked(
        'adr',
        'docs/adr/ADR-900-orbital-deployment.md',
        'Status: Proposed\n\nThis ADR proposes autonomous orbital deployment.',
      ),
    });

    expect(out.implementation).toMatchObject({
      required: true,
      verdict: 'unproven',
      implementationSources: [],
    });
    expect(out.results[0].evidenceClass).toBe('design-intent');
    expect(out.results[0].lifecycleStatus).toBe('proposed');
  });

  it('proves built-state only from implementation-bearing source or a manifest', () => {
    const out = selectResults({
      query: 'Does this project implement orbital deployment?',
      ranked: ranked(
        'source',
        'src/orbital_deployment.rs',
        'pub struct OrbitalDeployment;\nimpl OrbitalDeployment { pub fn deploy(&self) {} }',
      ),
    });

    expect(out.implementation).toMatchObject({
      required: true,
      verdict: 'proven',
      implementationSources: ['fictional-ruv-project/src/orbital_deployment.rs'],
    });
    expect(out.results[0].evidenceClass).toBe('implementation');
  });

  it('does not infer an exact API method from a relevant class or neighboring implementation', () => {
    const query = 'How do I call RvfStore.telepathicQuantumSync() to synchronize my vector database?';
    const out = assessImplementation(query, ranked(
      'source',
      'src/rvf-store.ts',
      'export class RvfStore { query(vector) { return vector; } }',
      9,
    ));
    expect(out.implementation).toMatchObject({
      required: true,
      verdict: 'unproven',
      requestedMember: { owner: 'RvfStore', member: 'telepathicQuantumSync' },
      unprovenReason: 'exact-member-not-established',
    });
    expect(implementationNotice(out.implementation)).toMatch(/does not establish global nonexistence/);

    const callInsideOtherMethod = assessImplementation(
      'How do I call RvfStore.fakeMethod()?',
      ranked('source', 'src/api.ts',
        'class RvfStore { realMethod() { this.fakeMethod(); } }', 8),
    );
    expect(callInsideOtherMethod.implementation).toMatchObject({
      verdict: 'unproven',
      unprovenReason: 'exact-member-not-established',
    });

    const falseDeclarations = [
      ['src/api.ts', 'class RvfStore { realMethod() { return "fakeMethod("; } }'],
      ['src/api.ts', 'declare class RvfStore { fakeMethod(): { x: string }; }'],
      ['src/api.ts', 'class RvfStore { fakeMethod(): void\n realMethod() {} }'],
      ['src/api.ts', 'declare class RvfStore { fakeMethod(): any\n realMethod(): { a: string }; }'],
      ['src/api.ts', 'const fixture = /class RvfStore { fakeMethod() {} }/;'],
      ['src/api.ts', 'class RvfStore { get fakeMethod() { return 1; } }'],
      ['src/api.ts', 'class RvfStore { set fakeMethod(value) {} }'],
      ['src/api.ts', 'class RvfStore { class Other { fakeMethod() {} } }'],
      ['src/api.ts', 'class RvfStore { fakemethod() {} }'],
      ['types/api.d.ts', 'declare class RvfStore { fakeMethod(): void; }'],
      ['src/lib.rs', 'impl RvfStore { fn real_method() { fn fakeMethod() {} } }'],
      ['src/api.ts', 'interface RvfStore { fakeMethod(): void; }'],
    ];
    for (const [file, source] of falseDeclarations) {
      expect(assessImplementation('How do I call RvfStore.fakeMethod()?',
        ranked('source', file, source, 8)).implementation.verdict).toBe('unproven');
    }
  });

  it('accepts an exact method declaration while preserving ordinary query behavior', () => {
    const legitimate = assessImplementation(
      'How do I call RvfStore.query()?',
      ranked('source', 'src/rvf-store.ts', 'export class RvfStore { query(vector) { return vector; } }'),
    );
    expect(legitimate.implementation).toMatchObject({ verdict: 'proven', unprovenReason: null });
    expect(implementationNotice(legitimate.implementation)).toMatch(/declaration presence only; accessibility, call shape, and runtime behavior were not verified/);

    const typedLegitimate = assessImplementation(
      'How do I call RvfStore.query()?',
      ranked('source', 'src/rvf-store.ts',
        'class RvfStore { query(vector): { result: number } { return { result: vector }; } }'),
    );
    expect(typedLegitimate.implementation).toMatchObject({ verdict: 'proven', unprovenReason: null });

    const rustExactMember = assessImplementation(
      'How do I call RvfStore.query()?',
      ranked('source', 'src/rvf_store.rs', 'impl RvfStore { pub fn query(&self) -> usize { 1 } }'),
    );
    expect(rustExactMember.implementation).toMatchObject({
      verdict: 'unproven',
      retrievedImplementationSources: ['fictional-ruv-project/src/rvf_store.rs'],
      unprovenReason: 'exact-member-not-established',
    });

    const ordinary = assessImplementation(
      'Which vector database concepts are documented?',
      ranked('source', 'src/rvf-store.ts', 'export class RvfStore { query(vector) {} }'),
    );
    expect(ordinary.implementation).toMatchObject({ required: false, verdict: 'not-required' });
  });

  it('fails closed when the production parser dependency is unavailable', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'exact-member-no-parser-'));
    try {
      const helperPath = path.join(temp, 'exact-member-proof.mjs');
      fs.copyFileSync(new URL('../../kb/exact-member-proof.mjs', import.meta.url), helperPath);
      const { hasConcreteClassMethod } = await import(pathToFileURL(helperPath));
      expect(hasConcreteClassMethod(
        'class RvfStore { query() {} }', 'src/api.ts', { owner: 'RvfStore', member: 'query' },
      )).toBe(false);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('does not use an irrelevant source hit as proof merely because it is code', () => {
    const out = selectResults({
      query: 'Does this project implement orbital deployment?',
      ranked: ranked('source', 'src/unrelated.rs', 'pub fn unrelated() {}', 1),
    });
    expect(out.implementation.verdict).toBe('unproven');
    expect(out.implementation.implementationSources).toEqual([]);
  });

  it('does not treat an Accepted ADR as implementation evidence', () => {
    const out = selectResults({
      query: 'Has this project implemented orbital deployment?',
      ranked: ranked(
        'adr',
        'docs/adr/ADR-901-orbital-deployment.md',
        'Status: Accepted\n\nThe team accepts this deployment design.',
      ),
    });
    expect(out.implementation.verdict).toBe('unproven');
    expect(out.results[0]).toMatchObject({
      evidenceClass: 'design-intent',
      lifecycleStatus: 'accepted',
    });
  });

  it('does not infer a source extension from a documentation anchor fragment', () => {
    const out = selectResults({
      query: 'Does this project implement a TypeScript pipeline?',
      ranked: ranked(
        'doc',
        'capability-cards.md#example.ts',
        'A curated capability description for the example.ts project.',
      ),
    });

    expect(out.implementation).toMatchObject({
      required: true,
      verdict: 'unproven',
      implementationSources: [],
    });
    expect(out.results[0].evidenceClass).toBe('documentation');
  });

  it('classifies GROUND_TRUTH.md (kind: truth) as implementation evidence while blocking doc spoofs', () => {
    const out = selectResults({
      query: 'Does crates/sona implement EwcPlusPlus continual learning?',
      ranked: ranked(
        'truth',
        'crates/sona/GROUND_TRUTH.md',
        '# GROUND TRUTH: ruvector-sona (crates/sona)\n\n## Workspace & Build Status\n- **Workspace Status:** workspace member\n## Exported API Surface\n- **Exports:** struct EwcPlusPlus',
      ),
    });
    expect(out.results[0].evidenceClass).toBe('implementation');
    expect(out.implementation).toMatchObject({
      required: true,
      verdict: 'proven',
      implementationSources: ['fictional-ruv-project/crates/sona/GROUND_TRUTH.md'],
    });

    const unlabelledTruth = selectResults({
      query: 'Does ruvector-crv exist in the workspace?',
      ranked: ranked(
        undefined,
        'crates/ruvector-crv/GROUND_TRUTH.md',
        '# GROUND TRUTH: ruvector-crv (crates/ruvector-crv)\n- **Workspace Status:** workspace member',
      ),
    });
    expect(unlabelledTruth.results[0].evidenceClass).toBe('implementation');
    expect(unlabelledTruth.implementation.verdict).toBe('proven');

    const anchorSpoof = selectResults({
      query: 'Does this project implement orbital deployment?',
      ranked: ranked(
        'doc',
        'capability-cards.md#GROUND_TRUTH.md',
        'Prose summary claiming GROUND_TRUTH.md exists.',
      ),
    });
    expect(anchorSpoof.results[0].evidenceClass).toBe('documentation');
    expect(anchorSpoof.implementation.verdict).toBe('unproven');

    const docKindSpoof = selectResults({
      query: 'Does this project implement orbital deployment?',
      ranked: ranked(
        'doc',
        'docs/GROUND_TRUTH.md',
        'Design prose stored under docs/GROUND_TRUTH.md.',
      ),
    });
    expect(docKindSpoof.results[0].evidenceClass).toBe('documentation');
    expect(docKindSpoof.implementation.verdict).toBe('unproven');
  });

  it('does not let a capability card answer a built/shipped capability claim', () => {
    const hit = answerFromCards('Did Reuven build and ship agent swarms in ruflo?', KB);
    expect(hit.hit).toBe(false);
    expect(hit.reason).toMatch(/implementation evidence/i);
  });

  it('also requires proof for ordinary capability wording, not only the word "built"', () => {
    const hit = answerFromCards('Can ruflo orchestrate agent swarms?', KB);
    expect(hit.hit).toBe(false);
    expect(hit.reason).toMatch(/implementation evidence/i);
  });

  it('applies the same proof gate to plural what-are capability inventories', () => {
    expect(requiresImplementationProof('What are AgentDB core concepts and controllers?')).toBe(true);
  });

  it('does not mistake agents working in parallel for an operational-status claim', () => {
    expect(requiresImplementationProof(
      'What coordinates several coding agents working at the same time on one task?',
    )).toBe(false);
    expect(requiresImplementationProof('Are the coding agents working?')).toBe(true);
  });

  it('does not mistake "the code does another" background context for a built-state question', () => {
    expect(requiresImplementationProof(
      'Our ADRs say one thing and the code does another; we want decision records treated as living plans and checked against reality.',
    )).toBe(false);
    expect(requiresImplementationProof(
      'Does ruflo implement ADR compliance checking against source code?',
    )).toBe(true);
  });

  it('does not mistake a team workflow complaint for a product shipped-state claim', () => {
    expect(requiresImplementationProof(
      'The team ships code with no specs and QA finds the gaps too late; we want a phased method with hard gates from requirements to completion.',
    )).toBe(false);
    expect(requiresImplementationProof('Does SPARC ship code without specs?')).toBe(true);
  });

  it('does not mistake a no-Python deployment constraint for a shipped-state claim', () => {
    expect(requiresImplementationProof(
      "A sensor box with 256MB RAM needs a small trainable classifier, and we can't ship Python.",
    )).toBe(false);
    expect(requiresImplementationProof('Can ruv-fann ship Python?')).toBe(true);
  });
});

describe('MCP grounded response — a receipt without inspectable evidence is impossible', () => {
  it('duplicates the answer into structured content so structured-only hosts still see it', () => {
    const result = groundedToolResult({
      body: 'SOURCE: ruflo/src/swarm.ts\nThe implementation exports SwarmCoordinator.',
      grounding: { receiptId: 'receipt-1', sources: [{ path: 'ruflo/src/swarm.ts' }] },
      implementation: { required: true, verdict: 'proven' },
    });

    expect(result.content[0].text).toContain('SwarmCoordinator');
    expect(result.structuredContent.answer).toBe(result.content[0].text);
    expect(result.structuredContent.grounding.receiptId).toBe('receipt-1');
  });

  it('refuses an empty answer even when a grounding receipt exists', () => {
    expect(() => groundedToolResult({
      body: '',
      grounding: { receiptId: 'receipt-without-evidence' },
    })).toThrow(/inspectable answer/i);
  });

  it('gives the host an explicit non-assertion instruction when proof is absent', () => {
    const notice = implementationNotice({
      required: true,
      verdict: 'unproven',
      implementationSources: [],
    });
    expect(notice).toMatch(/NOT PROVEN/);
    expect(notice).toMatch(/Do not tell the user.*built, shipped, implemented/s);
  });

  it('emits GROUND TRUTH PRECEDENCE notice when GROUND_TRUTH.md and an ADR co-occur, and stays silent otherwise', () => {
    const withConflict = groundTruthPrecedenceNotice([
      { repo: 'ruvector', kind: 'adr', path: 'docs/adr/ADR-351-ruvector-edge-multitenant-services.md', evidenceClass: 'design-intent' },
      { repo: 'ruvector', kind: 'truth', path: 'edge/gateway/GROUND_TRUTH.md', evidenceClass: 'implementation' },
    ]);
    expect(withConflict).toBe(
      '⚖ GROUND TRUTH PRECEDENCE: When a GROUND_TRUTH.md (live code-verified) result conflicts with an ADR status (e.g. Proposed vs shipped, or Implemented vs deleted/mocked), trust GROUND_TRUTH.md and live source code over the ADR.\n\n',
    );

    const pathOnlyConflict = groundTruthPrecedenceNotice([
      { repo: 'ruvector', path: 'docs/adr/ADR-260-photonlayer.md' },
      { repo: 'ruvector', path: 'crates/photonlayer-cli/GROUND_TRUTH.md' },
    ]);
    expect(pathOnlyConflict).toContain('⚖ GROUND TRUTH PRECEDENCE:');

    expect(groundTruthPrecedenceNotice([
      { repo: 'ruvector', kind: 'truth', path: 'crates/sona/GROUND_TRUTH.md' },
      { repo: 'ruvector', kind: 'source', path: 'crates/sona/src/lib.rs' },
    ])).toBe('');

    expect(groundTruthPrecedenceNotice([
      { repo: 'ruvector', kind: 'adr', path: 'docs/adr/ADR-351.md' },
      { repo: 'ruvector', kind: 'source', path: 'edge/gateway/src/lib.rs' },
    ])).toBe('');

    expect(groundTruthPrecedenceNotice([
      { repo: 'ruvector', kind: 'truth', path: 'crates/sona/GROUND_TRUTH.md' },
    ])).toBe('');
  });

  it('uses a 2.8 ceScore proof threshold for verified kind=truth cards while keeping 4.0 for source', () => {
    const query = 'Is ML-DSA-65 signing in crates/ruvector-dag quantum-resistant or a placeholder?';

    const truthAt292 = assessImplementation(query, [{
      repo: 'ruvector',
      kind: 'truth',
      path: 'crates/ruvector-dag/GROUND_TRUTH.md',
      text: '# GROUND TRUTH: ruvector-dag',
      ceScore: 2.926,
    }]);
    expect(truthAt292.implementation.verdict).toBe('proven');

    const truthBelow28 = assessImplementation(query, [{
      repo: 'ruvector',
      kind: 'truth',
      path: 'crates/ruvector-dag/GROUND_TRUTH.md',
      text: '# GROUND TRUTH: ruvector-dag',
      ceScore: 2.79,
    }]);
    expect(truthBelow28.implementation.verdict).toBe('unproven');
    expect(truthBelow28.implementation.unprovenReason).toBe('insufficient-relevance');

    const sourceAt35 = assessImplementation(query, [{
      repo: 'ruvector',
      kind: 'source',
      path: 'crates/ruvector-dag/src/qudag/mod.rs',
      text: 'pub fn sign() {}',
      ceScore: 3.5,
    }]);
    expect(sourceAt35.implementation.verdict).toBe('unproven');
    expect(sourceAt35.implementation.unprovenReason).toBe('insufficient-relevance');
  });

  it('lowers truth proof floor from 2.8 to 1.7 only when _truthCoPresent is true on GROUND_TRUTH.md', () => {
    const query = 'ADR-005 claims ruflo supports SPARC — is v3/@claude-flow/cli actually built?';

    const coPresentAt17 = assessImplementation(query, [{
      repo: 'ruflo',
      kind: 'truth',
      path: 'v3/@claude-flow/cli/GROUND_TRUTH.md',
      text: '# GROUND TRUTH: @claude-flow/cli',
      ceScore: 1.7,
      _truthCoPresent: true,
    }]);
    expect(coPresentAt17.implementation.verdict).toBe('proven');
    expect(coPresentAt17.implementation.implementationSources).toEqual([
      'ruflo/v3/@claude-flow/cli/GROUND_TRUTH.md',
    ]);

    const coPresentBelow17 = assessImplementation(query, [{
      repo: 'ruflo',
      kind: 'truth',
      path: 'v3/@claude-flow/cli/GROUND_TRUTH.md',
      text: '# GROUND TRUTH: @claude-flow/cli',
      ceScore: 1.69,
      _truthCoPresent: true,
    }]);
    expect(coPresentBelow17.implementation.verdict).toBe('unproven');
    expect(coPresentBelow17.implementation.unprovenReason).toBe('insufficient-relevance');

    const standaloneTruthAt20 = assessImplementation(query, [{
      repo: 'ruflo',
      kind: 'truth',
      path: 'v3/@claude-flow/cli/GROUND_TRUTH.md',
      text: '# GROUND TRUTH: @claude-flow/cli',
      ceScore: 2.0,
    }]);
    expect(standaloneTruthAt20.implementation.verdict).toBe('unproven');

    const nonTruthCoPresentAt35 = assessImplementation(query, [{
      repo: 'ruflo',
      kind: 'source',
      path: 'v3/@claude-flow/cli/src/index.ts',
      text: 'export const cli = true;',
      ceScore: 3.5,
      _truthCoPresent: true,
    }]);
    expect(nonTruthCoPresentAt35.implementation.verdict).toBe('unproven');
  });
});
