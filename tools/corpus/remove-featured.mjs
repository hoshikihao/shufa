import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCorpus } from './database.mjs';
import { supplementRecords, supplementSourceFiles } from './supplement.mjs';
import { catalog } from './catalog.mjs';
import { insertSql } from './sql.mjs';
import { normalizeQuery, searchTokens } from '../../worker/text.js';

const hash = text => createHash('sha256').update(text).digest('hex');
const literal = value => "CAST(X'" + Buffer.from(value).toString('hex') + "' AS TEXT)";
const manifestSQL = "SELECT value FROM corpus_meta WHERE key='manifest'";

// 生成补丁而不修改输入；所有语句必须作为一个原子 batch 执行。
export function cleanupPatch(db, { links = catalog.links, defaults = catalog.defaults.map(p => p.id), addSupplements = true } = {}) {
  const beforeText = db.prepare(manifestSQL).get().value, before = JSON.parse(beforeText);
  if (before.featured_removed || !db.prepare("SELECT 1 FROM collections WHERE id='featured'").get()) throw new Error('需要尚未清理精选的语料库');
  const removed = db.prepare("SELECT p.* FROM poems p WHERE EXISTS(SELECT 1 FROM occurrences o WHERE o.poem=p.n AND collection='featured') AND NOT EXISTS(SELECT 1 FROM occurrences o WHERE o.poem=p.n AND collection<>'featured') ORDER BY p.n").all();
  const indexedTitle = n => {
    const row = db.prepare('SELECT t_simp FROM title_annotations WHERE poem=?').get(n);
    return row && db.prepare('SELECT rowid FROM title_search WHERE title_search MATCH ? AND rowid=?').get('\"' + searchTokens(row.t_simp) + '\"', n) ? row : null;
  };
  const gone = new Set(removed.map(p => p.n)), replacements = new Map();
  const statements = ["INSERT INTO corpus_meta VALUES('cleanup_guard',CASE WHEN (SELECT value FROM corpus_meta WHERE key='manifest')=" + literal(beforeText) + " THEN 'ok' ELSE NULL END);"];
  const surviving = db.prepare('SELECT n,id FROM poems ORDER BY n').all().filter(p => !gone.has(p.n));
  const byID = new Map(surviving.map(p => [p.id, p.n]));
  const pending = addSupplements ? supplementRecords.filter(p => !db.prepare('SELECT 1 FROM aliases WHERE id=?').get(p.source.id)) : [];
  const { db: extra } = buildCorpus(':memory:', pending, { sourceFiles: supplementSourceFiles });
  const extraRows = [];
  try {
    const offset = table => db.prepare('SELECT coalesce(max(n),0) n FROM ' + table).get().n;
    const poemOffset = offset('poems'), occurrenceOffset = offset('occurrences');
    let fileN = offset('files'); const files = new Map();
    for (const row of extra.prepare('SELECT * FROM files').all()) {
      const existing = db.prepare('SELECT n FROM files WHERE path=?').get(row.path);
      if (existing) throw new Error('补录文件已存在但缺少对应别名，停止清理：' + row.path);
      files.set(row.n, ++fileN); statements.push(insertSql('files', Object.values({ ...row, n: fileN })));
    }
    for (const row of extra.prepare('SELECT * FROM collections').all()) statements.push(insertSql('collections', Object.values(row)).replace('INSERT INTO', 'INSERT OR IGNORE INTO'));
    for (const p of extra.prepare('SELECT * FROM poems ORDER BY n').all()) {
      if (byID.has(p.id)) throw new Error('补录正文已存在：' + p.id);
      const row = { ...p, n: p.n + poemOffset }; byID.set(p.id, row.n); extraRows.push(row);
      statements.push(insertSql('poems', Object.values(row)));
      const body = JSON.parse(inflateSync(p.body_blob));
      statements.push(insertSql('poem_search', [row.n, ...[p.title, p.author, body.original.join('\n')].map(searchTokens)]).replace('poem_search VALUES', 'poem_search(rowid,title,author,body) VALUES'));
    }
    for (const table of ['occurrences','members','aliases','search_display']) {
      for (const row of extra.prepare('SELECT * FROM ' + table).all()) {
        const mapped = { ...row, poem: row.poem + poemOffset };
        if (table === 'occurrences') { mapped.n += occurrenceOffset; mapped.file = files.get(row.file); }
        if (table === 'search_display') mapped.group_id += poemOffset;
        statements.push(insertSql(table, Object.values(mapped)));
      }
    }
    const affectedGroups = db.prepare("SELECT DISTINCT d.group_id FROM search_display d JOIN occurrences o ON o.poem=d.poem WHERE o.collection='featured'").all();
    for (const { group_id } of affectedGroups) {
      const survivors = db.prepare('SELECT poem FROM search_display WHERE group_id=? ORDER BY poem').all(group_id).filter(p => !gone.has(p.poem));
      if (survivors.length && survivors[0].poem !== group_id) {
        replacements.set(group_id, survivors[0].poem);
        statements.push('UPDATE search_display SET group_id=' + survivors[0].poem + ' WHERE group_id=' + group_id + ';');
      }
    }
    for (const p of removed) {
      const body = JSON.parse(inflateSync(p.body_blob));
      statements.push(insertSql('poem_search', ['delete', p.n, ...[p.title,p.author,body.original.join('\n')].map(searchTokens)]).replace('poem_search VALUES', 'poem_search(poem_search,rowid,title,author,body) VALUES'));
      const title = indexedTitle(p.n);
      if (title) statements.push(insertSql('title_search', ['delete', p.n, searchTokens(title.t_simp)]).replace('title_search VALUES', 'title_search(title_search,rowid,title) VALUES'));
    }
    if (removed.length) {
      const ids = removed.map(p=>p.n).join(',');
      for (const table of ['aliases','search_display','title_annotations','members']) statements.push('DELETE FROM ' + table + ' WHERE poem IN (' + ids + ');');
      statements.push('DELETE FROM poems WHERE n IN (' + ids + ');');
    }
    statements.push("DELETE FROM occurrences WHERE collection='featured';", "DELETE FROM members WHERE collection='featured';", "DELETE FROM collections WHERE id='featured';", "DELETE FROM files WHERE path='site/data/anthology.json' AND NOT EXISTS(SELECT 1 FROM occurrences WHERE file=files.n);", "DELETE FROM aliases WHERE id GLOB 'p[0-9][0-9][0-9][0-9]';");
    for (const p of links.filter(p => p.target)) {
      const n = byID.get(p.target);
      if (!n) throw new Error('核实的完整版本不存在：' + p.id);
      for (const id of [p.id,p.old_id].filter(Boolean)) if (!byID.has(id)) statements.push('INSERT OR REPLACE INTO aliases VALUES(' + literal(id) + ',' + n + ');');
    }
    for (const id of defaults) if (!byID.has(id)) throw new Error('默认完整版本不存在：' + id);
    const searchDigest = createHash('sha256'), titleDigest = createHash('sha256'), order = createHash('sha256');
    const groups = new Set(), normalized = new Set(); let missing = 0, compressed = 0, titleRecords = 0;
    const searchRows = extra.prepare('SELECT * FROM search_display ORDER BY poem').all().map(row => ({ ...row, poem: row.poem + poemOffset, group_id: row.group_id + poemOffset }));
    for (const row of db.prepare('SELECT * FROM search_display ORDER BY poem').iterate()) {
      if (gone.has(row.poem)) continue;
      const mapped = { ...row, group_id: replacements.get(row.group_id) || row.group_id };
      searchDigest.update(JSON.stringify(Object.values(mapped)) + '\n'); groups.add(mapped.group_id);
    }
    for (const row of searchRows) { searchDigest.update(JSON.stringify(Object.values(row)) + '\n'); groups.add(row.group_id); }
    for (const row of db.prepare('SELECT * FROM title_annotations ORDER BY poem').iterate()) if (!gone.has(row.poem)) { titleDigest.update(JSON.stringify(Object.values(row)) + '\n'); titleRecords++; }
    const countPoem = p => {
      order.update(p.id + '\n'); missing += p.missing; compressed += p.body_blob.length;
      const body = JSON.parse(inflateSync(p.body_blob));
      normalized.add(hash(JSON.stringify([p.title,p.author,body.original.join('\n')].map(normalizeQuery))).slice(0,32));
    };
    for (const p of db.prepare('SELECT * FROM poems ORDER BY n').iterate()) if (!gone.has(p.n)) countPoem(p);
    for (const p of extraRows) countPoem(p);
    const occurrences = db.prepare("SELECT count(*) n FROM occurrences WHERE collection<>'featured'").get().n + pending.length;
    const manifest = { ...before, records: byID.size, occurrences, duplicates: occurrences-byID.size, normalized_groups: normalized.size,
      missing, compressed_bytes: compressed, order_hash: order.digest('hex'), search_hash: searchDigest.digest('hex'), search_groups: groups.size,
      title_records: titleRecords, title_hash: titleDigest.digest('hex'), default_ids: defaults, retired_ids: links.filter(p => !p.target && !byID.has(p.old_id)).map(p=>p.old_id), featured_removed: true, catalog_hash: hash(JSON.stringify(links)) };
    delete manifest.featured_commit; delete manifest.featured_sha;
    // 补录不含词题；只减掉随独有旧记录移除的校补索引。
    manifest.title_corrected = before.title_corrected - removed.filter(p => indexedTitle(p.n)).length;
    manifest.dynasties = [...new Set([...db.prepare('SELECT DISTINCT dynasty FROM poems').all().map(p=>p.dynasty), ...pending.map(p=>p.dynasty)])].filter(Boolean).sort();
    manifest.version = hash(JSON.stringify([before.version,manifest])).slice(0,20);
    statements.push('UPDATE collections SET count=(SELECT count(*) FROM members WHERE collection=collections.id);', "UPDATE corpus_meta SET value=" + literal(JSON.stringify(manifest)) + " WHERE key='manifest';", "DELETE FROM corpus_meta WHERE key='cleanup_guard';");
    return { before: before.version, manifest, removed: removed.map(({ n,id,title,author })=>({ n,id,title,author })), statements };
  } finally { extra.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [input, output, sqlFile] = process.argv.slice(2).map(p=>resolve(p));
  if (!input || !output || !sqlFile || new Set([input,output,sqlFile]).size!==3 || existsSync(output) || existsSync(sqlFile)) throw new Error('需要源库、尚不存在的独立输出库和 SQL 路径');
  const source = new DatabaseSync(input, { readOnly: true });
  let patch;
  try { patch = cleanupPatch(source); await backup(source, output); } finally { source.close(); }
  const db = new DatabaseSync(output);
  try {
    db.exec('BEGIN'); for (const sql of patch.statements) db.exec(sql); db.exec('COMMIT');
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('清理后完整性校验失败');
    writeFileSync(sqlFile, patch.statements.join('\n')+'\n', { flag:'wx' });
    writeFileSync(output+'.report.json',JSON.stringify({ ...patch, statements: patch.statements.length },null,2),{flag:'wx'});
    console.log(JSON.stringify({ before:patch.before,after:patch.manifest.version,removed:patch.removed.length,records:patch.manifest.records,output,sqlFile }));
  } finally { db.close(); }
}
