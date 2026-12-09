import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeQuery, toSimplified, dynastyLabel } from '../../worker/text.js';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const compact = (value) => toSimplified(value).replace(/\s/gu, '');
const excerpt = (value, length) => {
  const chars = [...value.trim()];
  return chars.slice(0, length).join('') + (chars.length > length ? '…' : '');
};

// 只补充派生信息；不改诗文、段落、别名或来源。标点及文字差异仍各自成组。
export function populateSearchDisplay(db) {
  const groups = new Map(), subtitles = new Map(), digest = createHash('sha256');
  db.exec('BEGIN');
  try {
    db.exec(readFileSync(new URL('../../worker/search-schema.sql', import.meta.url), 'utf8'));
    const insert = db.prepare('INSERT INTO search_display VALUES(?,?,?,?,?,?)');
    const sources = db.prepare('SELECT metadata FROM occurrences WHERE poem=? ORDER BY n');
    for (const p of db.prepare('SELECT n,title,author,dynasty,body_blob,missing FROM poems ORDER BY n').iterate()) {
      const body = JSON.parse(inflateSync(p.body_blob));
      const paragraphs = body.simp || body.original;
      const key = hash(JSON.stringify([compact(p.title), compact(p.author), dynastyLabel(p.dynasty), compact(body.original.join('')), p.missing ? p.n : null]));
      if (!groups.has(key)) groups.set(key, p.n);
      let subtitle = '';
      for (const row of sources.all(p.n)) {
        const metadata = JSON.parse(row.metadata);
        const value = typeof metadata.prologue === 'string' ? metadata.prologue :
          typeof metadata.title === 'string' && compact(metadata.title) !== compact(p.title) ? metadata.title : '';
        if (value.trim()) { subtitle = excerpt(toSimplified(value), 160); break; }
      }
      const first = paragraphs.join('\n').trim().match(/^[^。！？!?；;\n]*[。！？!?；;]?/u)?.[0] || '';
      const values = [p.n, groups.get(key), normalizeQuery(p.title), normalizeQuery(p.author), subtitle, excerpt(toSimplified(first), 80)];
      insert.run(...values);
      if (subtitle && !subtitles.has(groups.get(key))) subtitles.set(groups.get(key), subtitle);
    }
    const fillSubtitle = db.prepare("UPDATE search_display SET subtitle=? WHERE group_id=? AND subtitle=''");
    for (const [group, subtitle] of subtitles) fillSubtitle.run(subtitle, group);
    for (const row of db.prepare('SELECT * FROM search_display ORDER BY poem').iterate()) digest.update(JSON.stringify(Object.values(row)) + '\n');
    db.exec('COMMIT');
    return { search_schema: 1, search_groups: groups.size, search_hash: digest.digest('hex') };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

// 为旧库创建独立副本后回填；拒绝原地修改及覆盖已有文件。
export async function upgradeSearchCopy(sourcePath, outputPath) {
  const sourceFile = resolve(sourcePath), outputFile = resolve(outputPath);
  if (sourceFile === outputFile || existsSync(outputFile)) throw new Error('输出必须是尚不存在的独立数据库路径');
  const source = new DatabaseSync(sourceFile, { readOnly: true });
  try {
    const manifest = JSON.parse(source.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get()?.value || 'null');
    if (manifest?.schema !== 2 || manifest.search_schema) throw new Error('需要尚未升级的 schema 2 源库');
    await backup(source, outputFile);
  } finally { source.close(); }
  const db = new DatabaseSync(outputFile);
  try {
    const manifest = JSON.parse(db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value);
    const search = populateSearchDisplay(db);
    const result = { ...manifest, ...search, bytes: db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size, version: hash(JSON.stringify([manifest.version, search])).slice(0, 20) };
    db.prepare("UPDATE corpus_meta SET value=? WHERE key='manifest'").run(JSON.stringify(result));
    return result;
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [source, output] = process.argv.slice(2);
  if (!source || !output) throw new Error('用法：node tools/corpus/search-display.mjs <源数据库> <新数据库>');
  console.log(JSON.stringify(await upgradeSearchCopy(source, output), null, 2));
}
