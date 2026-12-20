// The native app and the integration harness run the same SQLite sync engine.
export async function openWorkspace(db, makeId) {
  await db.exec(`CREATE TABLE IF NOT EXISTS workspace(
    id TEXT PRIMARY KEY,title TEXT NOT NULL,status TEXT NOT NULL,version INTEGER NOT NULL,
    opId TEXT,attempted INTEGER NOT NULL DEFAULT 0,conflict TEXT
  )`);
  let processing = false;
  const get = id => db.get('SELECT * FROM workspace WHERE id=?',id);
  const list = () => db.all('SELECT * FROM workspace ORDER BY id');
  async function store(row, opId=null) {
    await db.run(`INSERT INTO workspace VALUES (?,?,?,?,?,0,NULL) ON CONFLICT(id) DO UPDATE
      SET title=excluded.title,status=excluded.status,version=excluded.version,opId=excluded.opId,attempted=0,conflict=NULL`,
      row.id,row.title,row.status,row.version,opId);
  }
  async function save({id,title,status='open'}) {
    title = title.trim();
    if (!title || title.length>160 || !['open','resolved'].includes(status)) throw new Error('Invalid incident.');
    const before = id ? await get(id) : null;
    if (before?.attempted || before?.conflict) throw new Error('Sync or resolve the pending edit first.');
    const row = {id:id ?? makeId(),title,status,version:before?.version ?? 0};
    await store(row,before?.opId ?? makeId());
    return row.id;
  }
  async function resolve(id, keepMine) {
    const local = await get(id);
    if (!local?.conflict) throw new Error('No conflict to resolve.');
    const remote = JSON.parse(local.conflict);
    if (keepMine) await store({...local,version:remote?.version ?? 0},makeId());
    else if (remote) await store(remote);
    else await db.run('DELETE FROM workspace WHERE id=?',id);
  }
  async function sync(base, transport = fetch) {
    let applied=0, conflicts=0;
    const url = base.replace(/\/$/,'');
    for (const row of (await list()).filter(r=>r.opId && !r.conflict)) {
        await db.run('UPDATE workspace SET attempted=1 WHERE id=?',row.id);
        const res = await transport(url+'/operations',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({opId:row.opId,id:row.id,base:row.version,title:row.title,status:row.status})
        });
        if (res.status === 409) {
          const body=await res.json();
          await db.run('UPDATE workspace SET conflict=? WHERE id=?',JSON.stringify(body.server),row.id);
          conflicts++;
        } else {
          if (!res.ok) throw new Error(`Sync rejected (HTTP ${res.status}).`);
          await store(await res.json());
          applied++;
        }
      }
      const res = await transport(url+'/incidents');
      if (!res.ok) throw new Error(`Refresh failed (HTTP ${res.status}).`);
      for (const row of await res.json()) {
        if (!(await get(row.id))?.opId) await store(row);
      }
      return {applied,conflicts};
  }
  const exclusive = fn => async (...args) => {
    if (processing) throw new Error("Another operation is running.");
    processing=true;
    try { return await fn(...args); } finally { processing=false; }
  };
  return {list,save:exclusive(save),resolve:exclusive(resolve),sync:exclusive(sync)};
}
