import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
const runs=[];
for(let i=0;i<3;i++){
  const r=spawnSync(process.execPath,['--test','--test-reporter=spec'],{encoding:'utf8',timeout:90000});
  assert.equal(r.status,0,r.stdout+'\n'+r.stderr);
  const markers=r.stdout.split(/\r?\n/).map(line=>line.indexOf('{')>=0 ? line.slice(line.indexOf('{')):'')
    .filter(x=>x.startsWith('{"')).map(x=>JSON.parse(x));
  assert.equal(markers.length,3,r.stdout);
  runs.push(Object.assign({},...markers));
}
const ms=runs.map(r=>r.reopen_to_drain_ms).sort((a,b)=>a-b);
const report={environment:'Windows, Node.js 24, loopback HTTP, on-disk SQLite',runs,median_drain_ms:ms[1]};
writeFileSync('local-results.json',JSON.stringify(report,null,2)+'\n');
console.log(report);
