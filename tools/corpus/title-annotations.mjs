import { DatabaseSync, backup } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Converter } from 'opencc-js/cn2t';
import { toSimplified, normalizeQuery, searchTokens } from '../../worker/text.js';
import { findTitleAnnotation, applyTitleAnnotation } from '../../site/js/titles.js';

const traditional = Converter({ from: 'cn', to: 't' });
const hash = value => createHash('sha256').update(value).digest('hex');
export const titleData = JSON.parse(readFileSync(new URL('../../site/data/title-annotations.json', import.meta.url), 'utf8'));

// 独立校补层；不修改原题、正文、来源、分组或原有全文索引。
export function populateTitleAnnotations(db, data = titleData) {
  const rhythmic = new Map();
  for (const row of db.prepare("SELECT poem,metadata FROM occurrences WHERE collection IN ('ci','ci-selected') AND json_type(metadata,'$.rhythmic')='text' ORDER BY n").iterate()) {
    const meta = JSON.parse(row.metadata), prev = rhythmic.get(row.poem) || {};
    rhythmic.set(row.poem, { rhythmic: prev.rhythmic || meta.rhythmic, prologue: prev.prologue || meta.prologue });
  }
  const targets = new Map(data.entries.flatMap(e => e.targets.filter(t => t.id.startsWith('cp:')).map(t => [t.id, t])));
  const digest = createHash('sha256'); let records = 0, corrected = 0;
  db.exec('BEGIN');
  try {
    db.exec(readFileSync(new URL('../../worker/title-schema.sql', import.meta.url), 'utf8'));
    const insert = db.prepare('INSERT INTO title_annotations VALUES(?,?,?,?,?)');
    const fts = db.prepare('INSERT INTO title_search(rowid,title) VALUES(?,?)');
    for (const p of db.prepare('SELECT n,id,title,author,ts,tt,body_blob FROM poems ORDER BY n').iterate()) {
      const source = rhythmic.get(p.n), target = targets.get(p.id);
      if (!source && !target) continue;
      let entry = null;
      if (target) {
        const body = JSON.parse(inflateSync(p.body_blob)).original.join('\n').normalize('NFC');
        entry = findTitleAnnotation(data, p.id, p.title, p.author, hash(body));
      }
      const prologue = source?.prologue ? { simp: toSimplified(source.prologue), trad: traditional(source.prologue) } : null;
      const poem = applyTitleAnnotation({ t_simp: p.ts || p.title, t_trad: p.tt || p.title }, entry);
      const parts = entry ? { ...poem.title_parts, prologue: poem.title_parts.prologue || prologue } : {
        rhythmic: source?.rhythmic ? { simp: toSimplified(source.rhythmic), trad: traditional(source.rhythmic) } : null,
        title: null, prologue, status: 'unverified', evidence: []
      };
      const values = [p.n, poem.t_simp, poem.t_trad, normalizeQuery(poem.t_simp), JSON.stringify(parts)];
      insert.run(...values); digest.update(JSON.stringify(values) + '\n'); records++;
      if (entry) { fts.run(p.n, searchTokens(poem.t_simp)); corrected++; }
    }
    db.exec('COMMIT');
    return { title_schema: 1, title_records: records, title_corrected: corrected, title_hash: digest.digest('hex'), title_data_hash: hash(JSON.stringify(data)) };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export async function upgradeTitleCopy(sourcePath, outputPath) {
  const sourceFile = resolve(sourcePath), outputFile = resolve(outputPath);
  if (sourceFile === outputFile || existsSync(outputFile)) throw new Error('输出必须是尚不存在的独立数据库路径');
  const source = new DatabaseSync(sourceFile, { readOnly: true });
  try {
    const manifest = JSON.parse(source.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get()?.value || 'null');
    if (manifest?.search_schema !== 1 || manifest.title_schema) throw new Error('需要尚未校补题名的搜索库');
    await backup(source, outputFile);
  } finally { source.close(); }
  const db = new DatabaseSync(outputFile);
  try {
    const manifest = JSON.parse(db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get().value);
    const titles = populateTitleAnnotations(db);
    const result = { ...manifest, ...titles, version: hash(JSON.stringify([manifest.version, titles])).slice(0, 20), bytes: db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size };
    db.prepare("UPDATE corpus_meta SET value=? WHERE key='manifest'").run(JSON.stringify(result));
    return result;
  } finally { db.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [source, output] = process.argv.slice(2);
  if (!source || !output) throw new Error('用法：node tools/corpus/title-annotations.mjs <源数据库> <新数据库>');
  console.log(JSON.stringify(await upgradeTitleCopy(source, output), null, 2));
}
