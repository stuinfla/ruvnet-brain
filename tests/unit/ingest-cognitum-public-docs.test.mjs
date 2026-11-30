import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import {
  REPO_ALIASES,
  STORE_NAME,
  fetchCognitumPublicDocs,
  parseRpcPayload,
  renderMarkdownDoc,
  stampBrainMetadata,
  uriToRelativePath,
  writeSourceDocs,
} from '../../scripts/ingest-cognitum-public-docs.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts', 'ingest-cognitum-public-docs.mjs');

let tmpDir;
beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognitum-public-docs-test-')); });
afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('uriToRelativePath & markdown rendering', () => {
  it('maps cognitum:// URIs to safe relative .md paths and rejects traversal/non-cognitum schemes', () => {
    expect(uriToRelativePath('cognitum://guide/overview')).toBe('guide/overview.md');
    expect(uriToRelativePath('cognitum://guide/sdk/node')).toBe('guide/sdk/node.md');
    expect(uriToRelativePath('cognitum://api/errors.md')).toBe('api/errors.md');

    expect(() => uriToRelativePath('https://example.com/foo')).toThrow(/non-cognitum/i);
    expect(() => uriToRelativePath('cognitum://guide/../secrets')).toThrow(/unsafe/i);
    expect(() => uriToRelativePath('cognitum://')).toThrow(/empty path/i);
  });

  it('keeps # H1 on line 1 while adding public provenance metadata', () => {
    const md = renderMarkdownDoc({
      uri: 'cognitum://guide/sdk/node',
      name: 'Node.js SDK Reference',
      mimeType: 'text/markdown',
      relPath: 'guide/sdk/node.md',
      text: '# Node.js SDK — @cognitum/sdk\n\n## Installation\n\n```bash\nnpm install @cognitum/sdk\n```',
    });
    expect(md.startsWith('# Node.js SDK — @cognitum/sdk\n\n> **Source:**')).toBe(true);
    expect(md).toContain('`cognitum://guide/sdk/node`');
    expect(md).toContain('Visibility:** Public documentation');
  });
});

describe('parseRpcPayload', () => {
  it('parses both direct application/json and text/event-stream MCP responses', () => {
    const jsonRes = parseRpcPayload(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { resources: [] } }), 'application/json', 1);
    expect(jsonRes.result).toEqual({ resources: [] });

    const sseBody = [
      'data: {"jsonrpc":"2.0","method":"notifications/initialized","params":{}}',
      '',
      'data: {"jsonrpc":"2.0","id":2,"result":{"contents":[{"uri":"cognitum://guide/overview","text":"# Overview"}]}}',
      '',
    ].join('\n');
    const sseRes = parseRpcPayload(sseBody, 'text/event-stream; charset=utf-8', 2);
    expect(sseRes.result.contents[0].uri).toBe('cognitum://guide/overview');
  });

  it('throws loudly on JSON-RPC errors', () => {
    expect(() => parseRpcPayload(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32601, message: 'Method not found' },
    }), 'application/json', 1)).toThrow(/Method not found/);
  });
});

describe('writeSourceDocs & stampBrainMetadata', () => {
  it('syncs markdown files and prunes stale files without leaving ghost docs', () => {
    const srcDir = path.join(tmpDir, 'src');
    const stale = path.join(srcDir, 'guide', 'removed.md');
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, '# Removed\n');

    const stats = writeSourceDocs(srcDir, [{
      uri: 'cognitum://guide/overview',
      name: 'Overview',
      mimeType: 'text/markdown',
      relPath: 'guide/overview.md',
      text: '# Cognitum Overview\n\nPublic docs.',
    }]);

    expect(stats).toEqual({ written: 1, removed: 1, total: 1 });
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(path.join(srcDir, 'guide', 'overview.md'))).toBe(true);
  });

  it('stamps updateManaged:false, capability card, and aliases without touching PRIVATE-STORES.json', () => {
    const kbOut = path.join(tmpDir, 'kb');
    fs.mkdirSync(kbOut, { recursive: true });
    fs.writeFileSync(path.join(kbOut, 'SOURCE.json'), JSON.stringify({ stores: { ruvector: { kbName: 'ruvector', updateManaged: true } } }, null, 2));
    fs.writeFileSync(path.join(kbOut, 'capability-cards.md'), '# Capability Cards\n\n## ruvector\nVector search.\n');
    fs.writeFileSync(path.join(kbOut, 'repo-aliases.json'), JSON.stringify({ ruvector: ['rvf'] }, null, 2));

    stampBrainMetadata(kbOut, 12);

    const src = JSON.parse(fs.readFileSync(path.join(kbOut, 'SOURCE.json'), 'utf8'));
    expect(src.stores[STORE_NAME]).toMatchObject({
      kbName: STORE_NAME,
      origin: 'local-ingest',
      updateManaged: false,
      resources: 12,
      url: 'https://api.cognitum.one/v1/mcp/sse',
    });
    expect(src.stores.ruvector.updateManaged).toBe(true);

    const cards = fs.readFileSync(path.join(kbOut, 'capability-cards.md'), 'utf8');
    expect(cards.startsWith('# Capability Cards\n\n## ruvector\nVector search.\n')).toBe(true);
    expect(cards).toContain(`## ${STORE_NAME}\n`);

    const aliases = JSON.parse(fs.readFileSync(path.join(kbOut, 'repo-aliases.json'), 'utf8'));
    expect(aliases[STORE_NAME]).toEqual(REPO_ALIASES);
    expect(fs.existsSync(path.join(kbOut, 'PRIVATE-STORES.json'))).toBe(false);
  });
});

describe('isDirectInvocation + --dry-run hermetic MCP flow', () => {
  it('executes --help cleanly through a symlink', () => {
    const linkDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(linkDir);
    const link = path.join(linkDir, 'ingest-cognitum-link.mjs');
    fs.symlinkSync(SCRIPT, link);
    const r = spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8', timeout: 15_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('--dry-run');
  });

  it('fetches & validates all resources in --dry-run without writing to srcDir or kbOut', async () => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const rpc = JSON.parse(body);
        res.setHeader('content-type', 'application/json');
        if (rpc.method === 'resources/list') {
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              resources: [
                { uri: 'cognitum://guide/overview', name: 'Overview', description: 'Platform', mimeType: 'text/markdown' },
                { uri: 'https://ignored.example/private', name: 'Ignored', mimeType: 'text/markdown' },
              ],
            },
          }));
          return;
        }
        if (rpc.method === 'resources/read' && rpc.params?.uri === 'cognitum://guide/overview') {
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { contents: [{ uri: 'cognitum://guide/overview', mimeType: 'text/markdown', text: '# Cognitum Overview\n\nPublic.' }] },
          }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32000, message: 'Not found' } }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const url = `http://127.0.0.1:${port}/v1/mcp/sse`;
      const docs = await fetchCognitumPublicDocs(url);
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({ uri: 'cognitum://guide/overview', relPath: 'guide/overview.md', h1: 'Cognitum Overview' });

      const srcDir = path.join(tmpDir, 'dry-src');
      const kbOut = path.join(tmpDir, 'dry-kb');
      const run = await execFileAsync(process.execPath, [SCRIPT, '--dry-run', '--url', url, '--src-dir', srcDir, '--out', kbOut], {
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(run.stdout).toContain('DRY RUN — validated 1 public resources');
      expect(fs.existsSync(srcDir)).toBe(false);
      expect(fs.existsSync(kbOut)).toBe(false);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
