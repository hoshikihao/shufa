import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// 直接执行生产 SQL；只把同步 SQLite 的调用形态适配为 D1，不模拟查询结果。
export function localD1(db = new DatabaseSync(':memory:')) {
  const wrap = (sql, args = []) => ({ bind: (...values) => wrap(sql, values),
    async first() { return db.prepare(sql).get(...args) || null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } }; }, sql, args });
  return { db, prepare: wrap, async batch(statements) {
    db.exec('BEGIN');
    try { const results = []; for (const s of statements) results.push({ results: db.prepare(s.sql).all(...s.args) }); db.exec('COMMIT'); return results; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  } };
}
export async function worksFixture() {
  const binding = localD1();
  binding.db.exec(readFileSync(new URL('../worker/account-schema.sql', import.meta.url), 'utf8'));
  const images = new Map();
  const env = { ACCOUNT_DB: binding, WORK_IMAGES: {
    async put(key, data) { images.set(key, new Uint8Array(data)); },
    async get(key) { const data = images.get(key); return data ? { arrayBuffer: async () => data.buffer, body: data } : null; },
    async delete(key) { images.delete(key); }
  } };
  return { env, images, close: () => binding.db.close() };
}

export function schemaStatements(sql) {
  const statements=[];let current='',trigger=false;
  for(const line of sql.split('\n')) {
    const text=line.trim();if(!text||text.startsWith('--'))continue;
    if(!current) trigger=/^CREATE TRIGGER/i.test(text);
    current+=' '+text;
    if((!trigger&&text.endsWith(';'))||(trigger&&text==='END;')) {statements.push(current.trim());current='';trigger=false;}
  }
  if(current.trim())throw Error('incomplete schema');return statements;
}
