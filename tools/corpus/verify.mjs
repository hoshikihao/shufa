import { DatabaseSync } from 'node:sqlite';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { normalizeQuery, searchTokens } from '../../worker/text.js';

const filename = process.argv[2];
if (!filename) throw new Error('需要待核验数据库路径');
const db = new DatabaseSync(filename, { readOnly: true });
const expected = new Map(['李白', '杜甫', '苏轼', '明月', '明月松间照', '春江潮水连海平', '学而时习之', '天命之谓性', '人之初', '床前明月光', '云对雨'].map((q) => [q, []]));
let checked = 0;
for (const p of db.prepare('SELECT n,id,title,author,body_blob,missing FROM poems ORDER BY n').iterate()) {
  const body = JSON.parse(inflateSync(p.body_blob));
  if (body.v !== 1 || !Array.isArray(body.original)) throw new Error('正文包格式错误：' + p.id);
  for (const paragraphs of [body.original, body.simp, body.trad].filter(Boolean)) if (paragraphs.length !== body.original.length || !paragraphs.every((s) => typeof s === 'string')) throw new Error('段落不对应：' + p.id);
  const original = [p.title, p.author, body.original.join('\n')].map((s) => s.normalize('NFC'));
  const id = 'cp:' + createHash('sha256').update(JSON.stringify(original)).digest('hex').slice(0, 32);
  if (id !== p.id || !!p.missing !== !original[2].trim()) throw new Error('标识或缺正文状态错误：' + p.id);
  const normalized = original.map(normalizeQuery);
  for (const [q, ids] of expected) if (normalized.some((s) => s.includes(q))) ids.push(p.n);
  checked++;
}
const queries = [];
for (const [q, ids] of expected) {
  const actual = db.prepare('SELECT rowid FROM poem_search WHERE poem_search MATCH ? ORDER BY rowid').all('"' + searchTokens(q) + '"').map((p) => p.rowid);
  const equal = JSON.stringify(actual) === JSON.stringify(ids);
  if (!equal) throw new Error('索引与独立全文核对不一致：' + q);
  queries.push({ q, matches: actual.length, equal });
}
const foreignChecks = {
  occurrences: db.prepare('SELECT count(*) n FROM occurrences o LEFT JOIN poems p ON p.n=o.poem LEFT JOIN files f ON f.n=o.file WHERE p.n IS NULL OR f.n IS NULL').get().n,
  members: db.prepare('SELECT count(*) n FROM members m LEFT JOIN poems p ON p.n=m.poem LEFT JOIN collections c ON c.id=m.collection WHERE p.n IS NULL OR c.id IS NULL').get().n,
  aliases: db.prepare('SELECT count(*) n FROM aliases a LEFT JOIN poems p ON p.n=a.poem WHERE p.n IS NULL').get().n
};
if (Object.values(foreignChecks).some(Boolean)) throw new Error('来源关联存在孤立项');
const report = { checked, integrity: db.prepare('PRAGMA integrity_check').get().integrity_check, foreignChecks, queries,
  source_files: db.prepare('SELECT count(*) n FROM files').get().n, collections: db.prepare('SELECT count(*) n FROM collections').get().n,
  source_occurrences: db.prepare('SELECT count(*) n FROM occurrences').get().n,
  ftsPlan: db.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM poem_search WHERE poem_search MATCH ? AND rowid>? ORDER BY rowid LIMIT 12').all('"' + searchTokens('明月') + '"', 0) };
writeFileSync(filename + '.verification.json', JSON.stringify(report, null, 2), { flag: 'wx' });
console.log(JSON.stringify(report, null, 2)); db.close();
