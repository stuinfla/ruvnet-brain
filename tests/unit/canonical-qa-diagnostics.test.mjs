import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..');
describe('canonical QA diagnostics',()=>{
  it('retains failed qualification receipt with embedded exact test report',()=>{
    const y=fs.readFileSync(path.join(root,'.github/workflows/canonical-qa.yml'),'utf8');
    const qualify=y.indexOf('node scripts/release-qualification.mjs --suite source --report /tmp/source-qualification.json');
    const upload=y.indexOf('name: Preserve exact-source qualification failures');
    expect(qualify).toBeGreaterThan(0);expect(upload).toBeGreaterThan(qualify);
    const step=y.slice(upload,y.indexOf('\n  canonical-qa:',upload));
    expect(step).toContain('if: always()');expect(step).toContain('uses: actions/upload-artifact@v4');
    expect(step).toContain('path: |');
    expect(step).toContain('/tmp/source-qualification.json');
    expect(step).toContain('/tmp/source-qualification.json.diagnostics/');
    const integration=fs.readFileSync(path.join(root,'.github/workflows/integration-linux.yml'),'utf8');
    expect(integration).toContain('/tmp/integration.json.diagnostics/');
    expect(step).toContain('github.event.pull_request.head.sha || github.sha');
    const source=fs.readFileSync(path.join(root,'scripts/release-qualification.mjs'),'utf8');
    expect(source).toContain('testReport, results, failure');
  });
});
