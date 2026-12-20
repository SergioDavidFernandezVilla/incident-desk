import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const key = /^[a-zA-Z0-9_-]{1,80}$/;
function valid(v) {
  return v && typeof v.opId === 'string' && key.test(v.opId) &&
    typeof v.id === 'string' && key.test(v.id) && Number.isSafeInteger(v.base) && v.base >= 0 &&
    typeof v.title === 'string' && v.title.trim().length > 0 && v.title.length <= 160 &&
    ['open','resolved'].includes(v.status);
}

export function openServer(path = 'server.sqlite') {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY,title TEXT NOT NULL,status TEXT NOT NULL,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,payload TEXT NOT NULL,code INTEGER NOT NULL,body TEXT NOT NULL);
  `);
  const current = db.prepare('SELECT * FROM incidents WHERE id=?');
  function apply(input) {
    const {opId,id,base,title,status} = input;
    const payload = JSON.stringify([id,base,title,status]);
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = db.prepare('SELECT * FROM operations WHERE id=?').get(opId);
      if (prior) {
        db.exec('COMMIT');
        return prior.payload === payload
          ? [prior.code,JSON.parse(prior.body),true]
          : [422,{error:'operation_id_reused'},false];
      }
      const existing = current.get(id);
      let code, body;
      if ((existing?.version ?? 0) !== base) {
        code = 409;
        body = {error:'version_conflict',server:existing ?? null};
      } else {
        code = existing ? 200 : 201;
        body = {id,title,status,version:base+1};
        db.prepare(`INSERT INTO incidents VALUES (?,?,?,?) ON CONFLICT(id)
          DO UPDATE SET title=excluded.title,status=excluded.status,version=excluded.version`)
          .run(id,title,status,body.version);
      }
      db.prepare('INSERT INTO operations VALUES (?,?,?,?)').run(opId,payload,code,JSON.stringify(body));
      db.exec('COMMIT');
      return [code,body,false];
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary','Origin');
    }
    const reply = (code, body) => {
      res.writeHead(code, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type'});
        return res.end();
      }
      if (req.method === 'GET' && req.url === '/incidents') {
        return reply(200,db.prepare('SELECT * FROM incidents ORDER BY id').all());
      }
      if (req.method === 'POST' && req.url === '/operations') {
        req.setEncoding('utf8');
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (Buffer.byteLength(raw) > 8192) return reply(413,{error:'body_too_large'});
        }
        let body;
        try { body = JSON.parse(raw); } catch { return reply(400,{error:'invalid_json'}); }
        if (!valid(body)) return reply(400,{error:'invalid_operation'});
        const [code,value,replay] = apply(body);
        if (replay) res.setHeader('Idempotency-Replayed','true');
        return reply(code,value);
      }
      return reply(404,{error:'not_found'});
    } catch {
      return reply(500,{error:'server_error'});
    }
  });
  server.once('close',()=>db.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 18765);
  openServer().listen(port,'127.0.0.1',()=>console.log(`Incident API on http://127.0.0.1:${port}`));
}
