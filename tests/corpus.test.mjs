import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFile, normalizeFeatured, classifySource } from '../tools/corpus/normalize.mjs';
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
  const featured = normalizeFeatured([{ id: 'p0001', cat: '唐诗', t_trad: '靜夜思', t_simp: '静夜思', a_trad: '李白', a_simp: '李白', c_trad: '床前看月光。', c_simp: '床前看月光。' }]);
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
