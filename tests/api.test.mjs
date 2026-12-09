import { legacyRecords } from './legacy-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCorpus } from '../tools/corpus/database.mjs';
import { normalizeFile } from '../tools/corpus/normalize.mjs';
import worker from '../worker/index.js';
import { readFileSync } from 'node:fs';

function binding(db) {
  const queries = [];
  return { queries, prepare(sql) {
    return { bind(...args) {
      return { async all() { queries.push({ sql, args }); return { results: db.prepare(sql).all(...args) }; }, async first() { return db.prepare(sql).get(...args) || null; } };
    }, async all() { queries.push({ sql, args: [] }); return { results: db.prepare(sql).all() }; }, async first() { return db.prepare(sql).get() || null; } };
  } };
}
const poems = [...Array.from({ length: 15 }, (_, i) => ({ title: '明月' + i, author: '李白', paragraphs: ['明月松間照。' + i], id: 'uuid-' + i })), ...Array.from({ length: 13 }, (_, i) => ({ title: '长句' + i, author: '佚名', paragraphs: ['春'.repeat(64) + i] }))];
const records = [...normalizeFile('全唐诗/poet.tang.0.json', poems), ...normalizeFile('宋词/ci.song.0.json', [{ rhythmic: '水調歌頭', author: '蘇軾', paragraphs: ['明月幾時有。'] }]), ...normalizeFile('元曲/yuanqu.json', [{ title: '残目', author: '关汉卿', paragraphs: [] }]), ...normalizeFile('蒙学/guwenguanzhi.json', { chapter: '过秦论', author: '兩漢：賈誼', paragraphs: ['秦孝公據崤函之固。'] })];
const { db } = buildCorpus(':memory:', records);
const env = { DB: binding(db), ASSETS: { fetch: () => new Response('static') } };
const request = (path, options) => worker.fetch(new Request('https://shufa.test' + path, options), env);

test('默认十二篇采用明确的统一ID，所有分页大小均连续且不重复', async () => {
  const titles = ['春江花月夜','小石潭记','滕王阁序','兰亭集序','将进酒','水调歌头','定风波','念奴娇·赤壁怀古','陋室铭','爱莲说','锦瑟','岳阳楼记'];
  const entries = normalizeFile('全唐诗/poet.tang.0.json', [...titles.map(title => ({ title,author:'作者',paragraphs:['测试排序正文。'] })), ...poems]);
  const { db } = buildCorpus(':memory:', entries.reverse());
  const ids = titles.map(title => db.prepare('SELECT id FROM poems WHERE title=?').get(title).id);
  const row = db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get();
  db.prepare("UPDATE corpus_meta SET value=? WHERE key='manifest'").run(JSON.stringify({ ...JSON.parse(row.value), default_ids:ids }));
  const env = { DB: binding(db) };
  const get = async query => (await worker.fetch(new Request('https://shufa.test/api/poems'+query),env)).json();
  try {
    for (const limit of [1,5,12,24]) {
      let cursor; const items=[];
      do { const page=await get('?limit='+limit+(cursor?'&cursor='+encodeURIComponent(cursor):'')); assert.ok(page.items,JSON.stringify(page)); items.push(...page.items); cursor=page.next; } while(cursor);
      assert.equal(items.length,40); assert.equal(new Set(items.map(p=>p.id)).size,40);
      assert.deepEqual(items.slice(0,12).map(p=>p.t_simp),titles);
    }
  } finally { db.close(); }
});

test('全集按游标分页且不会重复，繁简查询一致', async () => {
  const first = await (await request('/api/poems?q=明月&limit=5')).json();
  assert.equal(first.items.length, 5);
  assert.ok(first.next);
  assert.ok(!('c_simp' in first.items[0]));
  const second = await (await request('/api/poems?q=明月&limit=5&cursor=' + encodeURIComponent(first.next))).json();
  assert.equal(new Set([...first.items, ...second.items].map((p) => p.id)).size, 10);
  const simple = await (await request('/api/poems?q=苏轼')).json();
  const trad = await (await request('/api/poems?q=蘇軾')).json();
  assert.deepEqual(simple.items, trad.items);
});

test('64字合法查询的完整分页游标仍能继续使用', async () => {
  const path = '/api/poems?q=' + '春'.repeat(64) + '&limit=5';
  const first = await (await request(path)).json();
  assert.equal(first.items.length, 5);
  const response = await request(path + '&cursor=' + encodeURIComponent(first.next));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items.length, 5);
});

test('按文集和朝代浏览，单字标题作者前缀查询可用', async () => {
  const ci = await (await request('/api/poems?collection=ci&dynasty=宋')).json();
  assert.equal(ci.items.length, 1);
  const author = await (await request('/api/poems?q=李&limit=24')).json();
  assert.equal(author.items.length, 15);
  assert.equal((await (await request('/api/poems?dynasty=元')).json()).items.length, 1);
});

test('单字稀有前缀通过标题和作者索引查询', async () => {
  await request('/api/poems?q=龘');
  const query = env.DB.queries.at(-1);
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + query.sql).all(...query.args).map((p) => p.detail).join('\n');
  assert.match(plan, /poems_title/);
  assert.match(plan, /poems_author/);
});

test('汉与两汉的繁简朝代名称使用同一过滤范围', async () => {
  const han = await (await request('/api/poems?dynasty=汉')).json();
  const traditional = await (await request('/api/poems?dynasty=兩漢')).json();
  assert.equal(han.items.length, 1);
  assert.deepEqual(han.items, traditional.items);
  assert.equal(han.items[0].dynasty, '汉');
});

test('详情解压完整正文，保留段落、来源及缺正文状态', async () => {
  const list = await (await request('/api/poems?q=蘇軾')).json();
  const detail = await (await request('/api/poems/' + list.items[0].id)).json();
  assert.equal(detail.c_simp, '明月几时有。');
  assert.deepEqual(detail.paragraphs_trad, ['明月幾時有。']);
  assert.match(detail.sources[0].path, /宋词/);
  const empty = await (await request('/api/poems?collection=yuanqu')).json();
  assert.equal(empty.items[0].missing, true);
  assert.equal((await request('/api/poems/not-found')).status, 404);
});

test('非法参数、过期游标和写请求明确失败', async () => {
  assert.equal((await request('/api/poems?limit=999')).status, 400);
  assert.equal((await request('/api/poems/%')).status, 400);
  assert.equal((await request('/api/poems?q=' + '春'.repeat(65))).status, 400);
  const first = await (await request('/api/poems?q=明月&limit=5')).json();
  assert.equal((await request('/api/poems?q=杜甫&cursor=' + encodeURIComponent(first.next))).status, 400);
  assert.equal((await request('/api/poems', { method: 'POST', body: '自写正文' })).status, 405);
  assert.equal((await request('/api/poems/../../unknown')).status, 200);
});

test('文集清单有覆盖统计，数据库不可用时返回503', async () => {
  const start = env.DB.queries.length;
  const result = await (await request('/api/collections')).json();
  assert.equal(result.collections.length, 4);
  assert.ok(result.dynasties.includes('唐'));
  assert.equal(env.DB.queries.slice(start).some((q) => /FROM poems/i.test(q.sql)), false);
  assert.equal((await worker.fetch(new Request('https://shufa.test/api/poems'), {})).status, 503);
  assert.equal(await (await request('/poems.html')).text(), 'static');
});


const searchRecords = [
  ...normalizeFile('宋词/ci.song.0.json', [
    { rhythmic: '永遇乐', author: '苏轼', paragraphs: ['明月如霜，好风如水。', '清景无限。'] },
    { rhythmic: '永遇乐', author: '苏轼', paragraphs: ['长忆别时，景疏楼上。'] },
    { rhythmic: '永遇乐', author: '苏轼', paragraphs: ['明月如霜，好风如水。', '𬘘清景无限。'] },
    { rhythmic: '浣溪沙', author: '苏轼', prologue: '徐州石潭谢雨，道上作。', paragraphs: ['簌簌衣巾落枣花。'] },
    { rhythmic: '明月如霜', author: '辛弃疾', paragraphs: ['怀苏轼，望明月。'] },
    { rhythmic: '赠苏轼', author: '佚名', paragraphs: ['东坡。'] }
  ]),
  ...normalizeFile('宋词/宋词三百首.json', [
    { rhythmic: '永遇樂', author: '蘇軾', paragraphs: ['明月如霜，好風如水。清景無限。'] }
  ])
];
const searchDB = buildCorpus(':memory:', searchRecords).db;
const searchEnv = { DB: binding(searchDB) };
const searchRequest = async (query) => worker.fetch(new Request('https://shufa.test/api/poems?' + query), searchEnv);
const searchData = async (query) => (await searchRequest(query)).json();

test('总数按同文合并，异文和同作者不同作品保留，跨页计数不变', async () => {
  const first = await searchData('q=永遇乐&limit=1');
  assert.equal(first.total, 3);
  const items = [...first.items]; let next = first.next;
  while (next) {
    const page = await searchData('q=永遇乐&limit=1&cursor=' + encodeURIComponent(next));
    assert.equal(page.total, 3); items.push(...page.items); next = page.next;
  }
  assert.equal(items.length, 3);
  assert.equal(new Set(items.map(p => p.id)).size, 3);
  assert.deepEqual(items.map(p => p.preview), ['明月如霜，好风如水。', '长忆别时，景疏楼上。', '明月如霜，好风如水。']);
  assert.equal(items[0].source_count, 2);
  assert.deepEqual(new Set(items[0].source_names), new Set(['宋词', '宋词三百首']));
  const detail = await (await worker.fetch(new Request('https://shufa.test/api/poems/' + items[0].id), searchEnv)).json();
  assert.equal(detail.sources.length, 2);
  assert.deepEqual(detail.paragraphs_simp, ['明月如霜，好风如水。', '清景无限。']);
});

test('作者按完整姓名统计，正文提及不计入作者，繁简和筛选一致', async () => {
  assert.equal((await searchData('q=苏轼&scope=author')).total, 4);
  assert.equal((await searchData('q=苏轼&scope=body')).total, 1);
  assert.equal((await searchData('q=苏轼&scope=title')).total, 1);
  assert.equal((await searchData('q=苏轼')).total, 6);
  const simple = await searchData('q=苏轼&scope=author&collection=ci-selected&dynasty=宋');
  const trad = await searchData('q=蘇軾&scope=author&collection=ci-selected&dynasty=宋代');
  assert.equal(simple.total, 1); assert.deepEqual(simple.items, trad.items);
  assert.equal((await searchData('q=苏&scope=author')).total, 0);
  assert.equal((await searchData('q=龘龘')).total, 0);
  assert.equal((await searchData('q=苏轼&scope=author&dynasty=唐')).total, 0);
});

test('完全匹配优先于正文，分页穿过不同相关性等级仍不漏不重', async () => {
  let page = await searchData('q=明月如霜&limit=1');
  assert.equal(page.total, 3); assert.equal(page.items[0].t_simp, '明月如霜');
  const ids = page.items.map(p => p.id);
  while (page.next) { page = await searchData('q=明月如霜&limit=1&cursor=' + encodeURIComponent(page.next)); ids.push(...page.items.map(p => p.id)); }
  assert.equal(ids.length, 3); assert.equal(new Set(ids).size, 3);
  const all = await searchData('q=明月如霜&limit=24');
  assert.deepEqual(ids, all.items.map(p => p.id));
});

test('列表直接提供真实题序或首句，不传正文包，非法范围和跨范围游标失败', async () => {
  const data = await searchData('q=浣溪沙');
  assert.equal(data.items[0].subtitle, '徐州石潭谢雨，道上作。');
  assert.equal(data.items[0].preview, '簌簌衣巾落枣花。');
  assert.ok(!('body_blob' in data.items[0]));
  assert.equal((await searchRequest('scope=unknown')).status, 400);
  assert.equal((await searchRequest('q=月&scope=body')).status, 400);
  const page = await searchData('q=永遇乐&limit=1');
  assert.equal((await searchRequest('q=永遇乐&scope=title&limit=1&cursor=' + encodeURIComponent(page.next))).status, 400);
});

test('单字完全匹配题目和作者优先，跨相关性等级分页稳定', async () => {
  const records = normalizeFile('全唐诗/poet.tang.0.json', [
    { title: '月夜', author: '李白', paragraphs: ['山中。'] },
    { title: '甲', author: '月明', paragraphs: ['山中。'] },
    { title: '乙', author: '月', paragraphs: ['山中。'] },
    { title: '月', author: '李白', paragraphs: ['山中。'] }
  ]);
  const { db } = buildCorpus(':memory:', records); const env = { DB: binding(db) };
  let cursor, titles = [];
  do {
    const p = new URLSearchParams({ q: '月', limit: '1' }); if (cursor) p.set('cursor', cursor);
    const data = await (await worker.fetch(new Request('https://shufa.test/api/poems?' + p), env)).json();
    assert.equal(data.total, 4); titles.push(...data.items.map(p => p.t_simp)); cursor = data.next;
  } while (cursor);
  assert.deepEqual(titles, ['月', '乙', '月夜', '甲']);
  const onlyTitles = await (await worker.fetch(new Request('https://shufa.test/api/poems?q=月&scope=title'), env)).json();
  assert.deepEqual(onlyTitles.items.map(p => p.t_simp), ['月', '月夜']);
  db.close();
});

test('通过原始ID读取同文详情仍保留该版本所属文集', async () => {
  const id = searchDB.prepare('SELECT id FROM poems WHERE n=7').get().id;
  const response = await worker.fetch(new Request('https://shufa.test/api/poems/' + id), searchEnv);
  const detail = await response.json();
  assert.equal(detail.cat, '宋词三百首');
  assert.equal(detail.sources.length, 2);
  assert.equal(detail.sources[0].poem_id, id);
});

test('非空标点输入不会悄悄变成全库浏览', async () => {
  for (const scope of ['all', 'author', 'body']) {
    const response = await searchRequest('q=' + encodeURIComponent('，。！？') + '&scope=' + scope);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /文字/);
  }
  assert.equal((await searchRequest('q=  ')).status, 200);
});


// 完整正文来自现有精选；检测补题缺失、误套同词牌和校补绕过分页的问题。
const anthologyForTitles = JSON.parse((await import('node:fs')).readFileSync(new URL('../docs/anthology.json', import.meta.url)));
const targetForTitles = anthologyForTitles.find(p => p.c_simp.startsWith('千古江山'));
const titleRecords = [
  ...legacyRecords([targetForTitles]),
  ...normalizeFile('宋词/ci.song.0.json', [
    { rhythmic: '永遇乐', author: '辛弃疾', paragraphs: targetForTitles.c_simp.match(/[^。]+。/g) },
    { rhythmic: '永遇乐', author: '辛弃疾', paragraphs: ['千古江山，此为不同正文。'] },
    { rhythmic: '永遇乐', author: '苏轼', paragraphs: [targetForTitles.c_simp] },
    { rhythmic: '水调歌头', author: '苏轼', prologue: '丙辰中秋，欢饮达旦，大醉，作此篇，兼怀子由。', paragraphs: ['明月几时有，把酒问青天。'] }
  ])
];
const titleDB = buildCorpus(':memory:', titleRecords).db;
const titleEnv = { DB: binding(titleDB) };
const titleRequest = async (path) => (await worker.fetch(new Request('https://shufa.test/api/' + path), titleEnv)).json();
test('校补词题进入标题搜索且同文合并，旧ID详情保留原题及校补依据', async () => {
  for (const q of ['京口北固亭怀古', '京口北固亭懷古', '永遇乐·京口北固亭怀古']) {
    const data = await titleRequest('poems?scope=title&q=' + encodeURIComponent(q) + '&limit=1');
    assert.equal(data.total, 1);
    assert.equal(data.items[0].t_simp, '永遇乐·京口北固亭怀古');
    assert.equal(data.next, null);
  }
  for (const id of ['cp:28d21d4026cdb2e8c41ba131aa32fb35', 'cp:51d8a67f4f098354eabe17e5868dca59', targetForTitles.id]) {
    const p = await titleRequest('poems/' + encodeURIComponent(id));
    assert.equal(p.t_trad, '永遇樂·京口北固亭懷古');
    assert.equal(p.original_t_simp, '永遇乐');
    assert.equal(p.title_parts.rhythmic.simp, '永遇乐');
    assert.equal(p.title_parts.title.simp, '京口北固亭怀古');
    assert.ok(p.title_parts.evidence[0].url.startsWith('https://'));
    assert.equal(p.c_simp.replace(/\s/gu, ''), targetForTitles.c_simp);
  }
});
test('同作者同词牌的其他正文不套题，完整题序不能冒充词题', async () => {
  const all = await titleRequest('poems?scope=title&q=永遇乐&limit=1');
  const items = [...all.items]; let next = all.next;
  while (next) {
    const page = await titleRequest('poems?scope=title&q=永遇乐&limit=1&cursor=' + encodeURIComponent(next));
    assert.equal(page.total, 3); items.push(...page.items); next = page.next;
  }
  assert.equal(new Set(items.map(p => p.id)).size, 3);
  assert.equal(items.filter(p => p.t_simp.includes('京口')).length, 1);
  const result = await titleRequest('poems?scope=title&q=水调歌头');
  const p = await titleRequest('poems/' + encodeURIComponent(result.items[0].id));
  assert.equal(p.t_simp, '水调歌头');
  assert.equal(p.title_parts.title, null);
  assert.equal(p.title_parts.status, 'unverified');
  assert.equal(p.title_parts.prologue.simp, '丙辰中秋，欢饮达旦，大醉，作此篇，兼怀子由。');
});

test('非词文集的现代说明不提升为词题序', async () => {
  const local = buildCorpus(':memory:', normalizeFile('水墨唐诗/test.json', [{ title: '蜀先主庙', author: '刘禹锡', prologue: '此诗歌颂了开国之君刘备的历史功绩。', paragraphs: ['天地英雄气，千秋尚凛然。'] }])).db;
  const r = await worker.fetch(new Request('https://shufa.test/api/poems?q=蜀先主庙'), { DB: binding(local) });
  const p = (await r.json()).items[0];
  assert.equal(p.title_parts, null);
  local.close();
});
