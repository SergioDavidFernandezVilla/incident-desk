import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openServer } from './server.mjs';
import { openWorkspace } from './sync.mjs';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'incident-sync-'));
  const server=openServer(join(dir,'server.sqlite'));
  const clients=[];
  t.after(async()=>{for (const c of clients) c.close();await new Promise(done=>server.close(done));await rm(dir,{recursive:true,force:true});});
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const url='http://127.0.0.1:'+server.address().port;
  async function client(name) {
    const db=new DatabaseSync(join(dir,name+'.sqlite'));
    let closed=false;
    const close=()=>{if (!closed) {closed=true;db.close();}};
    clients.push({close});
    return {...await openWorkspace({
      exec:s=>db.exec(s),run:(s,...p)=>db.prepare(s).run(...p),
      get:(s,...p)=>db.prepare(s).get(...p),all:(s,...p)=>db.prepare(s).all(...p)
    },randomUUID),close};
  }
  return {url,client};
}
const item=(id,title)=>({id,title});
const post=(url,op)=>fetch(url+'/operations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(op)});

test('persists 200 queued changes while offline and drains them after reopening',async t=>{
  const {url,client}=await fixture(t);
  let app=await client('mobile');
  for (let i=0;i<200;i++) await app.save({title:'Incident '+i});
  await assert.rejects(app.sync(url,async()=>{throw new TypeError('offline');}),/offline/);
  app.close();
  app=await client('mobile');
  assert.equal((await app.list()).filter(x=>x.opId).length,200);
  const start=performance.now();
  assert.equal((await app.sync(url)).applied,200);
  const elapsed=performance.now()-start;
  const rows=await fetch(url+'/incidents').then(r=>r.json());
  assert.equal(new Set(rows.map(r=>r.id)).size,200);
  assert.equal((await app.list()).filter(x=>x.opId).length,0);
  t.diagnostic(JSON.stringify({offline:200,synced:200,reopen_to_drain_ms:+elapsed.toFixed(2)}));
});

test('replays 100 concurrent duplicate POSTs with one resulting row and version',async t=>{
  const {url}=await fixture(t);
  const op={id:'x',opId:'shared',base:0,title:'Scanner offline',status:'open'};
  const responses=await Promise.all(Array.from({length:100},()=>post(url,op)));
  assert.equal(responses.filter(r=>r.status===201).length,100);
  assert.equal(responses.filter(r=>r.headers.get('Idempotency-Replayed')==='true').length,99);
  assert.equal((await post(url,{...op,title:'Another payload'})).status,422);
  for (const response of responses) assert.equal((await response.json()).version,1);
  const rows=await fetch(url+'/incidents').then(r=>r.json());
  assert.equal(rows.length,1);
  assert.equal(rows[0].version,1);
  t.diagnostic(JSON.stringify({requests:100,replays:99,rows:1,version:1}));
});

test('preserves edits after a stale version, then applies both resolution choices',async t=>{
  const {url,client}=await fixture(t);
  const a=await client('a'),b=await client('b');
  const id=await a.save({title:'Original'});
  await a.sync(url);await b.sync(url);
  for(const keep of [true,false]){
    await a.save(item(id,'Server edit'));await b.save(item(id,'Local edit'));
    await a.sync(url);
    assert.equal((await b.sync(url)).conflicts,1);
    assert.equal((await b.list())[0].title,'Local edit');
    assert.equal(JSON.parse((await b.list())[0].conflict).title,'Server edit');
    await b.resolve(id,keep);
    await b.sync(url);await a.sync(url);
    assert.equal((await a.list())[0].title,keep?'Local edit':'Server edit');
    assert.equal((await b.list())[0].conflict,null);
  }
  t.diagnostic(JSON.stringify({conflicts:2,resolved:2}));
});

test('retries a committed operation if its response is lost',async t=>{
  const {url,client}=await fixture(t);
  const a=await client('a');
  await a.save({title:'Retry me'});
  await assert.rejects(a.sync(url,async(destination,options)=>{
    const res=await fetch(destination,options);
    await res.text();
    throw new Error('response lost');
  }),/response lost/);
  assert.equal((await a.list())[0].attempted,1);
  assert.equal((await a.sync(url)).applied,1);
  assert.equal((await a.list())[0].version,1);
});
