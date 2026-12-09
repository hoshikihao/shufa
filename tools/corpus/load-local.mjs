import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { searchTokens } from '../../worker/text.js';
import { insertSql } from './sql.mjs';

// 使用本机已有 Wrangler 的本地 D1 绑定，不接受远端模式；本地目标必须为空。
const [filename, state] = process.argv.slice(2);
if (!filename || !state) throw new Error('用法：node tools/corpus/load-local.mjs <数据库> <本地状态目录>');
const source = new DatabaseSync(resolve(filename), { readOnly: true });
try {
  const manifest = source.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get();
  if (JSON.parse(manifest?.value || 'null')?.schema !== 2) throw new Error('源库 schema 必须为 2，请先重新构建');
} catch (error) { source.close(); throw error; }
const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
const { getPlatformProxy } = await import(pathToFileURL(join(globalRoot, 'wrangler/wrangler-dist/cli.js')));
const proxy = await getPlatformProxy({ configPath: resolve('wrangler.local.jsonc'), persist: { path: join(resolve(state), 'v3') } });
const target = proxy.env.DB;
const searchReady = JSON.parse(source.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value).search_schema === 1;
const titlesReady = JSON.parse(source.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value).title_schema === 1;
let statements = [];
async function flush() {
  if (statements.length) { await target.exec(statements.join('\n')); statements = []; }
}
async function insert(table, values) {
  const sql = insertSql(table, values);
  if (sql.length < 95000) {
    statements.push(sql);
    if (statements.length === 40) await flush();
  } else {
    await flush();
    // 大值绑定参数，SQL 文本保持在 D1 的 100KB 上限内。
    const params = values.map((v) => v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v);
    await target.prepare('INSERT INTO ' + table + ' VALUES(' + values.map(() => '?').join(',') + ')').bind(...params).run();
  }
}
try {
  const existing = await target.prepare("SELECT name FROM sqlite_master WHERE name='poems'").first();
  if (existing) throw new Error('本地目标已有数据，请为新版本使用新的状态目录');
  const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8').split(';').map((s) => s.trim()).filter(Boolean);
  if (searchReady) schema.push(...readFileSync(new URL('../../worker/search-schema.sql', import.meta.url), 'utf8').split(';').map((s) => s.trim()).filter(Boolean));
  if (titlesReady) schema.push(...readFileSync(new URL('../../worker/title-schema.sql', import.meta.url), 'utf8').split(';').map(s => s.trim()).filter(Boolean));
  await target.batch(schema.map((sql) => target.prepare(sql)));
  for (const table of ['files', 'collections', 'poems', 'occurrences', 'members', 'aliases', ...(searchReady ? ['search_display'] : []), ...(titlesReady ? ['title_annotations'] : [])]) {
    let count = 0;
    for (const row of source.prepare('SELECT * FROM ' + table).iterate()) {
      await insert(table, Object.values(row)); count++;
      if (count % 50000 === 0) console.log(table, count);
    }
    await flush();
    console.log(table, 'complete', count);
  }
  let count = 0;
  for (const row of source.prepare('SELECT n,title,author,body_blob FROM poems').iterate()) {
    const body = JSON.parse(inflateSync(row.body_blob));
    const values = [row.n, ...[row.title, row.author, body.original.join('\n')].map(searchTokens)];
    // 内容为空的 FTS 表没有可读正文；显式插入 rowid。
    const sql = insertSql('poem_search', values).replace('poem_search VALUES', 'poem_search(rowid,title,author,body) VALUES');
    if (sql.length < 95000) { statements.push(sql); if (statements.length === 40) await flush(); }
    else { await flush(); await target.prepare('INSERT INTO poem_search(rowid,title,author,body) VALUES(?,?,?,?)').bind(...values).run(); }
    if (++count % 50000 === 0) console.log('FTS', count);
  }
  await flush();
  if (titlesReady) {
    for (const row of source.prepare("SELECT poem,t_simp FROM title_annotations WHERE json_extract(parts,'$.status')='verified'").iterate()) {
      await target.prepare('INSERT INTO title_search(rowid,title) VALUES(?,?)').bind(row.poem, searchTokens(row.t_simp)).run();
    }
  }
  const check = await target.prepare('SELECT count(*) records FROM poems').first();
  if (check.records !== source.prepare('SELECT count(*) records FROM poems').get().records) throw new Error('本地 D1 行数校验失败');
  // 所有数据和索引就绪后才写入可服务的版本标识。
  for (const row of source.prepare('SELECT * FROM corpus_meta').iterate()) await target.prepare('INSERT INTO corpus_meta VALUES(?,?)').bind(row.key, row.value).run();
  console.log('Local D1 ready', check);
} finally { source.close(); await proxy.dispose(); }
