import { legacyRecords } from './legacy-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFile, classifySource } from '../tools/corpus/normalize.mjs';
import { buildCorpus } from '../tools/corpus/database.mjs';
import { normalizeQuery, searchTokens } from '../worker/text.js';

test('经书保留原章与全部段落，不把介绍当正文', () => {
  const list = normalizeFile('四书五经/mengzi.json', [{ chapter: '梁惠王上', paragraphs: ['孟子見梁惠王。', '王曰：叟，不遠千里而來。'] }]);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, '梁惠王上');
  assert.deepEqual(list[0].paragraphs, ['孟子見梁惠王。', '王曰：叟，不遠千里而來。']);
  assert.equal(list[0].source.pointer, '/0');
  assert.equal(classifySource('五代诗词/nantang/authors.json').kind, 'metadata');
  assert.equal(classifySource('全唐诗/表面结构字.json').kind, 'metadata');
  assert.throws(() => classifySource('未知/poems.json'), /未识别/);
});

test('嵌套选集与组诗保留作者、朝代和子题', () => {
  const list = normalizeFile('蒙学/qianjiashi.json', { title: '千家詩', author: '编者', content: [{ type: '五言律詩', content: [{ chapter: '攜妓納涼晚際遇雨', author: '（唐）杜甫', paragraphs: [{ subchapter: '其一', paragraphs: ['落日放船好，輕風生浪遲。'] }] }] }] });
  assert.equal(list.length, 1);
  assert.equal(list[0].author, '杜甫');
  assert.equal(list[0].dynasty, '唐');
  assert.match(list[0].title, /其一/);
  assert.ok(list[0].hierarchy.includes('五言律詩'));
});

test('缺正文仍保留可查询记录，长章不截断', () => {
  const empty = normalizeFile('元曲/yuanqu.json', [{ dynasty: 'yuan', author: '关汉卿', title: '尾', paragraphs: [] }]);
  assert.equal(empty.length, 1);
  assert.deepEqual(empty[0].paragraphs, []);
  const text = '天地玄黃'.repeat(7000);
  const long = normalizeFile('蒙学/wenzimengqiu.json', { title: '文字蒙求', author: '王筠', content: [{ title: '卷一', paragraphs: [text] }] });
  assert.equal(long[0].paragraphs[0], text);
});

test('两字和混合繁简查询使用一致的词项', () => {
  assert.equal(normalizeQuery('明月松間照'), normalizeQuery('明月松间照'));
  assert.equal(searchTokens('杜甫').split(' ').length, 1);
  assert.equal(searchTokens('明月松间照').split(' ').length, 4);
  assert.equal(normalizeQuery('頭髮、後來'), '头发后来');
});

test('朝代同义名称统一，诗经保留国风和周南层级', () => {
  const article = normalizeFile('蒙学/guwenguanzhi.json', { title: '古文觀止', content: [{ chapter: '黃岡竹樓記', author: '宋代：王禹偁', paragraphs: ['黃岡之地多竹。'] }] });
  assert.equal(article[0].dynasty, '宋');
  const poem = normalizeFile('诗经/shijing.json', [{ title: '关雎', chapter: '国风', section: '周南', content: ['关关雎鸠。'] }])[0];
  assert.deepEqual(poem.hierarchy, ['国风', '周南', '关雎']);
  const { db } = buildCorpus(':memory:', [poem]);
  const source = db.prepare('SELECT hierarchy,metadata FROM occurrences').get();
  assert.ok(JSON.parse(source.hierarchy).includes('国风') || JSON.parse(source.metadata).chapter === '国风');
  db.close();
});

test('幽梦影作者据固定版本文集说明补足并保留依据', () => {
  const poem = normalizeFile('幽梦影/youmengying.json', [{ content: '读经宜冬，其神专也。', comment: ['曹秋岳曰。'] }])[0];
  assert.equal(poem.author, '张潮');
  assert.equal(poem.metadata.author_source, '幽梦影/README.md');
});

test('原文版本、重复来源、复用源ID和精选别名均能追溯', () => {
  const a = normalizeFile('全唐诗/poet.tang.0.json', [{ id: 'same-uuid', title: '靜夜思', author: '李白', paragraphs: ['床前看月光。'] }])[0];
  const b = { ...a, source: { ...a.source, path: '全唐诗/唐诗三百首.json' } };
  const c = normalizeFile('全唐诗/error/poet.tang.0.json', [{ id: 'same-uuid', title: '靜夜思', author: '李白', paragraphs: ['床前明月光。'], error_type: ['异文'] }])[0];
  const featured = legacyRecords([{ id: 'p0001', cat: '唐诗', t_trad: '靜夜思', t_simp: '静夜思', a_trad: '李白', a_simp: '李白', c_trad: '床前看月光。', c_simp: '床前看月光。' }]);
  const { db, report } = buildCorpus(':memory:', [...featured, a, b, c]);
  assert.equal(report.records, 2);
  assert.equal(report.occurrences, 4);
  assert.equal(db.prepare('SELECT count(*) n FROM occurrences WHERE source_id=?').get('same-uuid').n, 3);
  const preferred = db.prepare('SELECT poem FROM aliases WHERE id=?').get('same-uuid').poem;
  assert.equal(db.prepare('SELECT poem FROM aliases WHERE id=?').get('p0001').poem, preferred);
  const ids = db.prepare('SELECT id FROM poems ORDER BY id').all();
  const rebuilt = buildCorpus(':memory:', [c, b, a, ...featured]);
  assert.deepEqual(rebuilt.db.prepare('SELECT id FROM poems ORDER BY id').all(), ids);
  assert.equal(db.prepare('SELECT rowid FROM poem_search WHERE poem_search MATCH ?').all('"' + searchTokens('明月') + '"').length, 1);
  db.close(); rebuilt.db.close();
});

test('重建顺序改变时分页版本失效，但诗文标识保持稳定', () => {
  const entries = normalizeFile('全唐诗/poet.tang.0.json', [{ title: '甲', author: '李白', paragraphs: ['明月。'] }, { title: '乙', author: '杜甫', paragraphs: ['清风。'] }]);
  const first = buildCorpus(':memory:', entries), second = buildCorpus(':memory:', [...entries].reverse());
  assert.notEqual(first.report.version, second.report.version);
  assert.deepEqual(first.db.prepare('SELECT id FROM poems ORDER BY id').all(), second.db.prepare('SELECT id FROM poems ORDER BY id').all());
  first.db.close(); second.db.close();
});

test('精简存储保留原文版本和短语位置，不保存未使用的分组与词数', () => {
  const entries = normalizeFile('全唐诗/poet.tang.0.json', [
    { title: '甲', author: '李白', paragraphs: ['明月松間照。', '清泉石上流。'] },
    { title: '乙', author: '李白', paragraphs: ['明月照松間。'] }
  ]);
  const { db, report } = buildCorpus(':memory:', entries);
  assert.equal(report.schema, 2);
  assert.equal(report.records, 2);
  assert.ok(!db.prepare('PRAGMA table_info(poems)').all().some((c) => c.name === 'group_id'));
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='poem_search_docsize'").get().n, 0);
  assert.deepEqual(db.prepare('SELECT rowid FROM poem_search WHERE poem_search MATCH ? AND rowid>? ORDER BY rowid LIMIT 12')
    .all('"' + searchTokens('明月松间照') + '"', 0).map((p) => p.rowid), [1]);
  assert.equal(db.prepare('SELECT count(*) n FROM poem_search WHERE poem_search MATCH ?').get('"' + searchTokens('李白') + '"').n, 2);
  db.close();
});


test('同文分组只合并繁简和分段差异，保留标点、异文和缺正文记录', () => {
  const entries = normalizeFile('宋词/ci.song.0.json', [
    { rhythmic: '永遇乐', author: '苏轼', paragraphs: ['明月如霜。', '好风如水。'] },
    { rhythmic: '永遇樂', author: '蘇軾', paragraphs: ['明月如霜。好風如水。'] },
    { rhythmic: '永遇乐', author: '苏轼', paragraphs: ['明月如霜，好风如水。'] },
    { rhythmic: '永遇乐', author: '苏轼', paragraphs: ['𬘘明月如霜。好风如水。'] },
    { rhythmic: '残题', author: '苏轼', paragraphs: [] },
    { rhythmic: '殘題', author: '蘇軾', paragraphs: [] }
  ]);
  const { db, report } = buildCorpus(':memory:', entries);
  const rows = db.prepare('SELECT poem,group_id FROM search_display ORDER BY poem').all();
  assert.equal(report.search_groups, 5);
  assert.equal(rows[0].group_id, rows[1].group_id);
  assert.equal(new Set(rows.slice(2).map(r => r.group_id)).size, 4);
  assert.notEqual(rows[2].group_id, rows[0].group_id);
  db.close();
});

test('旧库回填只写独立副本，原表内容和稳定标识完整保留，拒绝覆盖', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const { upgradeSearchCopy } = await import('../tools/corpus/search-display.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'shufa-search-test-'));
  const source = join(dir, 'source.sqlite'), output = join(dir, 'search.sqlite');
  const { db } = buildCorpus(source, normalizeFile('宋词/ci.song.0.json', [{ rhythmic: '永遇乐', author: '苏轼', paragraphs: ['明月如霜。'] }]));
  db.exec('DROP TABLE search_display');
  const manifest = JSON.parse(db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value);
  delete manifest.search_schema; delete manifest.search_groups; delete manifest.search_hash;
  db.prepare("UPDATE corpus_meta SET value=? WHERE key='manifest'").run(JSON.stringify(manifest));
  const rows = db.prepare('SELECT * FROM poems').all(); db.close();
  const before = readFileSync(source);
  const result = await upgradeSearchCopy(source, output);
  assert.equal(result.search_groups, 1);
  assert.deepEqual(readFileSync(source), before);
  const updated = new DatabaseSync(output, { readOnly: true });
  assert.deepEqual(updated.prepare('SELECT * FROM poems').all(), rows);
  assert.equal(updated.prepare('SELECT preview FROM search_display').get().preview, '明月如霜。');
  updated.close();
  await assert.rejects(upgradeSearchCopy(source, source), /独立/);
  await assert.rejects(upgradeSearchCopy(source, output), /独立/);
});

test('精选简体显示版相同也不能掩盖原文文字差异', () => {
  const featured = legacyRecords([{ id: 'p0001', cat: '宋词', t_trad: '浣溪沙', t_simp: '浣溪沙', a_trad: '蘇軾', a_simp: '苏轼', c_trad: '九廻腸。', c_simp: '九回肠。' }]);
  const other = normalizeFile('宋词/ci.song.0.json', [{ rhythmic: '浣溪沙', author: '苏轼', paragraphs: ['九回肠。'] }]);
  const { db, report } = buildCorpus(':memory:', [...featured, ...other]);
  assert.equal(report.search_groups, 2);
  assert.equal(new Set(db.prepare('SELECT group_id FROM search_display').all().map(r => r.group_id)).size, 2);
  db.close();
});

test('同文来源的真实题序可用于没有题序的代表记录', () => {
  const records = normalizeFile('宋词/ci.song.0.json', [
    { rhythmic: '浣溪沙', author: '苏轼', paragraphs: ['好風如水。'] },
    { rhythmic: '浣溪沙', author: '苏轼', prologue: '徐州石潭谢雨，道上作。', paragraphs: ['好风如水。'] }
  ]);
  const { db } = buildCorpus(':memory:', records);
  assert.deepEqual(db.prepare('SELECT subtitle FROM search_display ORDER BY poem').all().map(r => r.subtitle), ['徐州石潭谢雨，道上作。', '徐州石潭谢雨，道上作。']);
  db.close();
});

test('题名校补拒绝正文漂移，独立副本升级不改变原表或覆盖旧库', async () => {
  const { titleData, populateTitleAnnotations, upgradeTitleCopy } = await import('../tools/corpus/title-annotations.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'shufa-title-test-'));
  const path = join(root, 'before.sqlite'), output = join(root, 'after.sqlite');
  const p = JSON.parse(readFileSync(new URL('../docs/anthology.json', import.meta.url))).find(p => p.id === 'p0439');
  const { db } = buildCorpus(path, legacyRecords([p]));
  // 构造与上一个已部署版本相同的输入库；只移除本测试自己创建的校补层。
  const manifest = JSON.parse(db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value);
  for (const k of Object.keys(manifest)) if (k.startsWith('title_')) delete manifest[k];
  db.prepare("UPDATE corpus_meta SET value=? WHERE key='manifest'").run(JSON.stringify(manifest));
  db.exec('DROP TABLE title_search; DROP TABLE title_annotations'); db.close();
  const before = readFileSync(path);
  await upgradeTitleCopy(path, output);
  assert.deepEqual(readFileSync(path), before);
  const result = new DatabaseSync(output, { readOnly: true });
  assert.equal(result.prepare('SELECT t_simp FROM title_annotations').get().t_simp, '永遇乐·京口北固亭怀古');
  assert.equal(result.prepare('SELECT title FROM poems').get().title, '永遇樂');
  result.close();
  await assert.rejects(upgradeTitleCopy(path, output), /尚不存在/);
  await assert.rejects(upgradeTitleCopy(path, path), /尚不存在/);
  const broken = buildCorpus(':memory:', legacyRecords([p])).db;
  broken.exec('DROP TABLE title_search; DROP TABLE title_annotations');
  const bad = structuredClone(titleData); bad.entries.find(e => e.title.simp === '京口北固亭怀古').targets[0].body_sha256 = '0'.repeat(64);
  assert.throws(() => populateTitleAnnotations(broken, bad), /原文不一致/);
  assert.equal(broken.prepare("SELECT count(*) n FROM sqlite_master WHERE name='title_annotations'").get().n, 0);
  broken.close();
});
