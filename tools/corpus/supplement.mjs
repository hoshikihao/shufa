import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCorpus } from './database.mjs';
import { insertSql } from './sql.mjs';
import { searchTokens } from '../../worker/text.js';

const paths = ['site/data/corpus-supplement.json', 'tools/corpus/complete-works.json'];
const sources = paths.map(path => ({ path, bytes: readFileSync(new URL('../../' + path, import.meta.url)) }));
const bytes = Buffer.concat(sources.map(p => p.bytes));
export const supplementSourceFiles = Object.fromEntries(sources.map(({ path, bytes }) => [path, {
  sha: createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
}]));
export const supplementRecords = sources.flatMap(({ path, bytes }) => JSON.parse(bytes).map((p, i) => ({
  collection: { id: 'supplement', name: '古文补录' }, title: p.title, author: p.author, originalAuthor: p.author,
  dynasty: p.dynasty, paragraphs: p.paragraphs, hierarchy: ['古文补录', p.title],
  metadata: { source_url: p.source_url }, source: { path, pointer: '/' + i, id: p.id }
})));
const hash = value => createHash('sha256').update(value).digest('hex');

// 只追加补录，不更改原记录、编号、来源及题名校补；生成可审阅的独立 SQL。
export function supplementPatch(db) {
  const before = JSON.parse(db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value);
  if (before.schema !== 2 || before.search_schema !== 1) throw new Error('需要已建立搜索索引的 schema 2 语料库');
  for (const p of supplementRecords) {
    if (db.prepare('SELECT 1 FROM aliases WHERE id=?').get(p.source.id)) throw new Error('已补录：' + p.title);
  }
  const { db: extra, report } = buildCorpus(':memory:', supplementRecords, {
    sourceFiles: supplementSourceFiles
  });
  try {
    const offset = table => db.prepare('SELECT coalesce(max(n),0) n FROM ' + table).get().n;
    const poemOffset = offset('poems'), fileOffset = offset('files'), occurrenceOffset = offset('occurrences');
    const statements = [];
    const append = (table, transform) => {
      for (const row of extra.prepare('SELECT * FROM ' + table).all()) statements.push(insertSql(table, Object.values(transform(row))));
    };
    for (const row of extra.prepare('SELECT id FROM poems').all()) {
      if (db.prepare('SELECT 1 FROM poems WHERE id=?').get(row.id)) throw new Error('正文已存在，停止重复补录');
    }
    append('poems', row => ({ ...row, n: row.n + poemOffset }));
    append('files', row => ({ ...row, n: row.n + fileOffset }));
    append('collections', row => row);
    append('occurrences', row => ({ ...row, n: row.n + occurrenceOffset, poem: row.poem + poemOffset, file: row.file + fileOffset }));
    append('members', row => ({ ...row, poem: row.poem + poemOffset }));
    append('aliases', row => ({ ...row, poem: row.poem + poemOffset }));
    const searchRows = extra.prepare('SELECT * FROM search_display ORDER BY poem').all().map(row => ({ ...row, poem: row.poem + poemOffset, group_id: row.group_id + poemOffset }));
    for (const row of searchRows) statements.push(insertSql('search_display', Object.values(row)));
    for (const [i, p] of supplementRecords.entries()) {
      statements.push('INSERT INTO poem_search(rowid,title,author,body) VALUES(' +
        [poemOffset + i + 1, ...[p.title, p.author, p.paragraphs.join('\n')].map(searchTokens)].map(value => typeof value === 'number' ? value : "'" + value + "'").join(',') + ');');
    }
    const order = createHash('sha256'), search = createHash('sha256');
    for (const row of db.prepare('SELECT id FROM poems ORDER BY n').iterate()) order.update(row.id + '\n');
    for (const row of extra.prepare('SELECT id FROM poems ORDER BY n').iterate()) order.update(row.id + '\n');
    for (const row of db.prepare('SELECT * FROM search_display ORDER BY poem').iterate()) search.update(JSON.stringify(Object.values(row)) + '\n');
    for (const row of searchRows) search.update(JSON.stringify(Object.values(row)) + '\n');
    const manifest = { ...before, supplement_sha: hash(bytes), order_hash: order.digest('hex'), search_hash: search.digest('hex') };
    for (const key of ['records', 'occurrences', 'duplicates', 'normalized_groups', 'missing', 'compressed_bytes', 'search_groups']) manifest[key] += report[key];
    manifest.dynasties = [...new Set([...before.dynasties, ...report.dynasties])].sort();
    manifest.version = hash(JSON.stringify([before.version, manifest.supplement_sha])).slice(0, 20);
    statements.push("UPDATE corpus_meta SET value=CAST(X'" + Buffer.from(JSON.stringify(manifest)).toString('hex') + "' AS TEXT) WHERE key='manifest';");
    return { before: before.version, manifest, statements };
  } finally { extra.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [sourceArg, outputArg, sqlArg] = process.argv.slice(2);
  if (!sourceArg || !outputArg || !sqlArg) throw new Error('用法：node tools/corpus/supplement.mjs <源数据库> <新数据库> <SQL输出>');
  const sourcePath = resolve(sourceArg), outputPath = resolve(outputArg), sqlPath = resolve(sqlArg);
  if (new Set([sourcePath, outputPath, sqlPath]).size !== 3 || existsSync(outputPath) || existsSync(sqlPath)) throw new Error('输出必须是尚不存在的独立路径');
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  let patch;
  try { patch = supplementPatch(source); await backup(source, outputPath); } finally { source.close(); }
  const target = new DatabaseSync(outputPath);
  try {
    target.exec('BEGIN');
    for (const sql of patch.statements) target.exec(sql);
    target.exec('COMMIT');
    if (target.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('补录后数据库校验失败');
    writeFileSync(sqlPath, patch.statements.join('\n') + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ before: patch.before, version: patch.manifest.version, records: patch.manifest.records, search_groups: patch.manifest.search_groups, output: outputPath, sql: sqlPath }));
  } finally { target.close(); }
}
