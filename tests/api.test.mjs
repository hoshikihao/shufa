import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCorpus } from '../tools/corpus/database.mjs';
import { normalizeFile } from '../tools/corpus/normalize.mjs';
import worker from '../worker/index.js';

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
