import { legacyRecords } from './legacy-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCorpus } from '../tools/corpus/database.mjs';
import worker from '../worker/index.js';

test('补录迁移保留旧记录，新增完整五段正文、来源及繁简检索，拒绝重复执行', async () => {
  const { supplementRecords, supplementPatch } = await import('../tools/corpus/supplement.mjs');
  const { db } = buildCorpus(':memory:', legacyRecords([{ id: 'p0001', cat: '唐诗', t_trad: '舊篇', t_simp: '旧篇', a_trad: '李白', a_simp: '李白', c_trad: '明月。', c_simp: '明月。' }]));
  try {
    const original = db.prepare('SELECT * FROM poems').get();
    const patch = supplementPatch(db);
    db.exec('BEGIN');
    for (const sql of patch.statements) db.exec(sql);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT * FROM poems WHERE n=1').get(), original);
    const binding = { prepare(sql) { return { bind(...args) { return {
      async first() { return db.prepare(sql).get(...args); },
      async all() { return { results: db.prepare(sql).all(...args) }; }
    }; }, async first() { return db.prepare(sql).get(); } }; } };
    const get = async path => (await worker.fetch(new Request('https://shufa.test/api/' + path), { DB: binding })).json();
    const detail = await get('poems/supplement-xiaoshitanji');
    assert.equal(detail.t_simp, '小石潭记');
    assert.equal(detail.paragraphs_simp.length, 5);
    assert.deepEqual(detail.paragraphs_simp, supplementRecords[0].paragraphs);
    assert.equal(detail.paragraphs_trad.length, 5);
    assert.match(detail.paragraphs_trad[0], /^從小丘西行/);
    assert.match(detail.c_simp, /曰恕己，曰奉壹。$/);
    assert.equal(detail.sources[0].url, supplementRecords[0].metadata.source_url);
    assert.equal((await get('poems?q=小石潭記')).items[0].id, detail.id);
    assert.equal((await get('poems?q=四面竹树环合&scope=body')).items[0].id, detail.id);
    assert.equal(db.prepare('SELECT count(*) n FROM poems').get().n, 4);
    assert.throws(() => supplementPatch(db), /已补录/);
    assert.equal(patch.manifest.records, 4);
    assert.equal(patch.manifest.search_groups, 4);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally { db.close(); }
});
