import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { Converter } from 'opencc-js/cn2t';
import { toSimplified, normalizeQuery, searchTokens, CONVERTER_VERSION } from '../../worker/text.js';
import { SOURCE_COMMIT } from './normalize.mjs';
import { populateSearchDisplay } from './search-display.mjs';
import { populateTitleAnnotations } from './title-annotations.mjs';

const traditional = Converter({ from: 'cn', to: 't' });
const hash = (s) => createHash('sha256').update(s).digest('hex');
const json = (s) => JSON.stringify(s);

export function buildCorpus(filename, records, { sourceFiles = {}, featuredCommit = '', onProgress = () => {} } = {}) {
  if (filename !== ':memory:' && existsSync(filename)) throw new Error('输出数据库已存在，请使用新路径：' + filename);
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
  db.exec(readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8'));
  const insert = db.prepare('INSERT INTO poems VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  const fts = db.prepare('INSERT INTO poem_search(rowid,title,author,body) VALUES(?,?,?,?)');
  const occurrence = db.prepare('INSERT INTO occurrences VALUES(?,?,?,?,?,?,?,?,?,?)');
  const member = db.prepare('INSERT OR IGNORE INTO members VALUES(?,?)');
  const alias = db.prepare('INSERT OR IGNORE INTO aliases VALUES(?,?)');
  const files = new Map(), seen = new Map(), groups = new Set();
  const order = createHash('sha256');
  let occurrences = 0, missing = 0, compressedBytes = 0;
  db.exec('BEGIN');
  try {
    for (const p of records) {
      const original = [p.title, p.author, p.paragraphs.join('\n')].map((s) => s.normalize('NFC'));
      const key = hash(json(original)), id = 'cp:' + key.slice(0, 32);
      let n = seen.get(key);
      if (!n) {
        n = seen.size + 1; seen.set(key, n);
        order.update(id + '\n');
        const simple = p.editions?.simp || { title: toSimplified(p.title), author: toSimplified(p.author), paragraphs: p.paragraphs.map(toSimplified) };
        const trad = p.editions?.trad || { title: traditional(p.title), author: traditional(p.author), paragraphs: p.paragraphs.map(traditional) };
        const body = { v: 1, original: p.paragraphs, simp: json(simple.paragraphs) === json(p.paragraphs) ? null : simple.paragraphs, trad: json(trad.paragraphs) === json(p.paragraphs) ? null : trad.paragraphs };
        const raw = Buffer.from(json(body)), packed = deflateSync(raw);
        if (!inflateSync(packed).equals(raw)) throw new Error('正文压缩核对失败：' + id);
        compressedBytes += packed.length;
        const group = hash(json(original.map(normalizeQuery))).slice(0, 32); groups.add(group);
        const isMissing = !original[2].trim(); if (isMissing) missing++;
        insert.run(n, id, p.title, p.author, simple.title === p.title ? null : simple.title, simple.author === p.author ? null : simple.author,
          trad.title === p.title ? null : trad.title, trad.author === p.author ? null : trad.author, p.dynasty || '',
          [...original[2].matchAll(/\p{Script=Han}/gu)].length, packed, Number(isMissing));
        fts.run(n, ...original.map(searchTokens));
      } else if (p.dynasty) db.prepare("UPDATE poems SET dynasty=? WHERE n=? AND dynasty=''").run(p.dynasty, n);
      if (!files.has(p.source.path)) {
        const file = sourceFiles[p.source.path] || {};
        const fid = files.size + 1; files.set(p.source.path, fid);
        db.prepare('INSERT INTO files VALUES(?,?,?,?)').run(fid, p.source.path, p.source.path.startsWith('site/') ? featuredCommit : SOURCE_COMMIT, file.sha || '');
      }
      db.prepare('INSERT OR IGNORE INTO collections(id,name) VALUES(?,?)').run(p.collection.id, p.collection.name);
      const metadata = { ...p.metadata };
      for (const key of ['id', 'author']) delete metadata[key];
      if (metadata.title === p.title) delete metadata.title;
      if (p.originalAuthor !== p.author) metadata.original_author = p.originalAuthor;
      if (p.editions) metadata.editions = p.editions;
      occurrence.run(++occurrences, n, files.get(p.source.path), p.source.pointer, p.collection.id, p.dynasty || '', json(p.hierarchy), json(p.paragraphs.map((s) => s.length)), json(metadata), p.source.id);
      member.run(p.collection.id, n);
      if (p.source.id && !p.metadata.quality) alias.run(p.source.id, n);
      if (occurrences % 20000 === 0) { db.exec('COMMIT; BEGIN'); onProgress({ occurrences, records: seen.size }); }
    }
    db.exec('COMMIT');
    db.exec('UPDATE collections SET count=(SELECT count(*) FROM members WHERE members.collection=collections.id);');
    const report = { source_commit: SOURCE_COMMIT, converter: CONVERTER_VERSION, schema: 2, normalization: 2, records: seen.size, occurrences, duplicates: occurrences - seen.size,
      normalized_groups: groups.size, missing, compressed_bytes: compressedBytes, featured_commit: featuredCommit,
      featured_sha: sourceFiles['site/data/anthology.json']?.sha || '' };
    report.dynasties = db.prepare("SELECT DISTINCT dynasty FROM poems WHERE dynasty<>'' ORDER BY dynasty").all().map((p) => p.dynasty);
    Object.assign(report, populateSearchDisplay(db), populateTitleAnnotations(db));
    report.order_hash = order.digest('hex');
    report.version = hash(json(report)).slice(0, 20);
    report.bytes = db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size;
    db.prepare('INSERT INTO corpus_meta VALUES(?,?)').run('manifest', json(report));
    return { db, report };
  } catch (error) { db.close(); throw error; }
}
