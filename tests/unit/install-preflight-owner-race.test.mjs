import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const ROOT = path.resolve(import.meta.dirname, '../..');
describe('update preflight across native refresh owners', () => {
  it('rejects an advance after early admission without modifying updater bytes', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-owners-')));
    const kb = path.join(home, 'kb'); fs.mkdirSync(kb);
    fs.writeFileSync(path.join(kb, 'forge-update.mjs'), '// retained updater\n');
    const installer = pathToFileURL(path.join(ROOT, 'bin/install.mjs')).href;
    const locks = pathToFileURL(path.join(ROOT, 'kb/refresh-run.mjs')).href;
    const first = [
      "import {updateRuntimeRefusal,ensureUpdaterPrerequisites} from " + JSON.stringify(installer) + ";",
      "import {acquireRefreshLock,openRefreshReceipt,settleRefreshRun} from " + JSON.stringify(locks) + ";",
      "const kb=" + JSON.stringify(kb) + ",home=" + JSON.stringify(home) + ";",
      "if(updateRuntimeRefusal(kb))process.exit(9);process.stdout.write('admitted\\n');",
      "process.stdin.once('data',()=>{const lock=acquireRefreshLock({kbDir:kb,brainHome:home});",
      "const handle=openRefreshReceipt({brainHome:home,lock,action:'update',desiredVersion:'test'});",
      "try{ensureUpdaterPrerequisites(kb);process.exitCode=9;}catch(e){process.stdout.write(e.message+'\\n');process.exitCode=1;}",
      "finally{settleRefreshRun({handle,lock,status:'FAILED',detail:{reason:'runtime advanced'}});process.stdin.destroy();}});",
    ].join('\n');
    const child = spawn(process.execPath, ['--input-type=module', '-e', first], { stdio: ['pipe','pipe','pipe'] });
    let output = '', stderr = ''; child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { stderr += text; });
    const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    try {
      await new Promise((resolve, reject) => { child.stdout.once('data', text => { output += text; resolve(); }); child.once('close', code => reject(Error('early exit '+code+' '+stderr))); });
      expect(output).toContain('admitted');
      const second = [
        "import fs from 'node:fs';import {acquireRefreshLock,releaseRefreshLock} from " + JSON.stringify(locks) + ";",
        "const lock=acquireRefreshLock({kbDir:"+JSON.stringify(kb)+",brainHome:"+JSON.stringify(home)+"});",
        "fs.writeFileSync("+JSON.stringify(path.join(kb,'SOURCE.json'))+",JSON.stringify({brainVersion:'999.0.0'}));releaseRefreshLock(lock);",
      ].join('\n');
      expect(spawnSync(process.execPath,['--input-type=module','-e',second],{encoding:'utf8',timeout:5000}).status).toBe(0);
      child.stdout.on('data', text => { output += text; }); child.stdin.write('continue');
      expect(await ended, stderr).toBe(1);
      expect(output).toMatch(/older than installed runtime/);
      expect(fs.readFileSync(path.join(kb,'forge-update.mjs'),'utf8')).toBe('// retained updater\n');
      expect(fs.existsSync(path.join(home,'.kb.refresh-run.lock'))).toBe(false);
      const receipts = fs.readdirSync(path.join(home,'refresh-runs')).map(f=>JSON.parse(fs.readFileSync(path.join(home,'refresh-runs',f),'utf8')));
      expect(receipts.some(row=>row.status==='FAILED')).toBe(true);
    } finally { child.kill('SIGKILL'); await ended; fs.rmSync(home,{recursive:true,force:true}); }
  });
});
