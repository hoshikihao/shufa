import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildCorpus } from '../tools/corpus/database.mjs';
import { normalizeFile } from '../tools/corpus/normalize.mjs';
import { cleanupPatch } from '../tools/corpus/remove-featured.mjs';
import worker from '../worker/index.js';

const bind = db => ({ prepare(sql) { const run = args => ({ async first() { return db.prepare(sql).get(...args) || null; }, async all() { return { results: db.prepare(sql).all(...args) }; } }); return { ...run([]), bind: (...args) => run(args) }; } });
test('清理移除独有节选、精选来源和索引，保留共享原文、题名层与旧ID完整映射', async () => {
  const records = normalizeFile('全唐诗/poet.tang.0.json', [
    { title: '完整篇', author: '李白', paragraphs: ['明月松间照。清泉石上流。'] },
    { title: '独有节选', author: '李白', paragraphs: ['明月松间照。'] },
    { title: '异文', author: '李白', paragraphs: ['明月松间照，清泉石上流。'] }
  ]);
  records[1].collection = { id: 'featured', name: '本站精选' };
  records[1].source = { path: 'site/data/anthology.json', pointer: '/0', id: 'p0001' };
  const { db } = buildCorpus(':memory:', records);
  const rows = db.prepare('SELECT * FROM poems ORDER BY n').all();
  const ids = rows.map(p => p.id);
  const oldManifest = db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value;
  const patch = cleanupPatch(db, { links: [{ id: 'p0001', old_id: ids[1], target: ids[0] }], defaults: [ids[0]], addSupplements: false });
  assert.equal(db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value, oldManifest);
  const apply = () => { db.exec('BEGIN'); try { for (const sql of patch.statements) db.exec(sql); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };
  apply();
  assert.deepEqual(db.prepare('SELECT * FROM poems ORDER BY n').all(), [rows[0], rows[2]]);
  for (const table of ['collections','members','occurrences']) assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE ${table === 'collections' ? 'id' : 'collection'}='featured'`).get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM search_display WHERE poem=2 OR group_id=2').get().n, 0);
  const env = { DB: bind(db) };
  for (const id of ['p0001', ids[1]]) {
    const r = await worker.fetch(new Request('https://test/api/poems/' + id), env); const p = await r.json();
    assert.equal(r.status, 200); assert.equal(p.id, ids[0]); assert.equal(p.c_simp, '明月松间照。清泉石上流。');
    assert.ok(!JSON.stringify(p).includes('本站精选'));
  }
  const missing = await worker.fetch(new Request('https://test/api/poems/p0999'), env);
  assert.equal(missing.status, 410);
  assert.match((await missing.json()).error, /完整版本/);
  assert.throws(apply);
  assert.equal(db.prepare('SELECT count(*) n FROM poems').get().n, 2);
  db.close();
});
test('浏览器对全部诗文标识只请求统一详情接口，不加载精选静态文件', async () => {
  const { loadPoem } = await import('../site/js/poems.js');
  const previous = globalThis.fetch; const requests = [];
  globalThis.fetch = async url => { requests.push(url); return Response.json({ id: 'cp:full', c_simp: '完整正文' }); };
  try { assert.equal((await loadPoem('p0001')).id, 'cp:full'); assert.deepEqual(requests, ['/api/poems/p0001']); }
  finally { globalThis.fetch = previous; }
  for (const path of ['site/js/poems.js','tools/corpus/import.mjs','tools/writer.html']) assert.ok(!readFileSync(new URL('../'+path, import.meta.url),'utf8').includes('data/anthology.json'), path);
});

test('共享记录只清来源，同文组更换代表仍完整分页，版本漂移会原子回滚', async () => {
  const { legacyRecords } = await import('./legacy-fixture.mjs');
  const featured = legacyRecords([
    { id:'p0001',cat:'宋词',t_trad:'清風',t_simp:'清风',a_trad:'蘇軾',a_simp:'苏轼',c_trad:'清風明月。',c_simp:'清风明月。' },
    { id:'p0002',cat:'宋词',t_trad:'明月',t_simp:'明月',a_trad:'蘇軾',a_simp:'苏轼',c_trad:'明月清風。',c_simp:'明月清风。' }
  ]);
  const upstream = normalizeFile('宋词/ci.song.0.json',[
    { rhythmic:'清风',author:'苏轼',paragraphs:['清风明月。'] },
    { rhythmic:'明月',author:'蘇軾',paragraphs:['明月清風。'] }
  ]);
  const { db } = buildCorpus(':memory:',[...featured,...upstream]);
  const before = db.prepare('SELECT * FROM poems ORDER BY n').all();
  const titles = db.prepare('SELECT * FROM title_annotations ORDER BY poem').all();
  const links = [{id:'p0001',old_id:before[0].id,target:before[2].id},{id:'p0002',old_id:before[1].id,target:before[1].id}];
  const patch = cleanupPatch(db,{ links,defaults:[],addSupplements:false });
  db.exec('BEGIN');for(const sql of patch.statements) db.exec(sql);db.exec('COMMIT');
  assert.deepEqual(db.prepare('SELECT * FROM poems ORDER BY n').all(),before.slice(1));
  assert.deepEqual(db.prepare('SELECT * FROM title_annotations ORDER BY poem').all(),titles.filter(p=>p.poem!==before[0].n));
  assert.equal(db.prepare('SELECT group_id FROM search_display WHERE poem=?').get(before[2].n).group_id,before[2].n);
  const result=await (await worker.fetch(new Request('https://test/api/poems'),{DB:bind(db)})).json();
  assert.equal(result.total,2);assert.equal(result.items.length,2);
  assert.ok(!JSON.stringify(result).includes('本站精选'));
  const rows=db.prepare('SELECT * FROM poems ORDER BY n').all();
  db.exec('BEGIN');assert.throws(()=>{for(const sql of patch.statements) db.exec(sql);});db.exec('ROLLBACK');
  assert.deepEqual(db.prepare('SELECT * FROM poems ORDER BY n').all(),rows);
  assert.equal(db.prepare("SELECT count(*) n FROM corpus_meta WHERE key='cleanup_guard'").get().n,0);
  db.close();
});
