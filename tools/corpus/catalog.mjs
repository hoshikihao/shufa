import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url)));
const literal = value => "CAST(X'" + Buffer.from(value).toString('hex') + "' AS TEXT)";

// 兼容表只记录完整版本的标识与核对依据，不携带旧正文。
export function catalogStatements(db, { links = catalog.links, defaults = catalog.defaults.map(p => p.id), required = true } = {}) {
  const statements = [];
  const lookup = db.prepare('SELECT n FROM poems WHERE id=?');
  for (const link of links.filter(p => p.target)) {
    const target = lookup.get(link.target);
    if (!target) { if (required) throw new Error('旧链接完整版本不存在：' + link.id); else continue; }
    for (const id of [link.id, link.old_id].filter(Boolean)) {
      // 独立上游原文的稳定标识优先；只映射已清掉的旧记录。
      if (lookup.get(id)) continue;
      statements.push('INSERT OR REPLACE INTO aliases VALUES(' + literal(id) + ',' + target.n + ');');
    }
  }
  const available = defaults.filter(id => lookup.get(id));
  if (required && available.length !== defaults.length) throw new Error('默认完整版本不齐');
  return { statements, defaults: available };
}
export function applyCatalog(db) {
  const patch = catalogStatements(db);
  for (const sql of patch.statements) db.exec(sql);
  const row = db.prepare("SELECT value FROM corpus_meta WHERE key='manifest'").get();
  const manifest = { ...JSON.parse(row.value), default_ids: patch.defaults, retired_ids: catalog.links.filter(p => !p.target && !db.prepare('SELECT 1 FROM poems WHERE id=?').get(p.old_id)).map(p=>p.old_id), featured_removed: true,
    catalog_hash: createHash('sha256').update(JSON.stringify(catalog)).digest('hex') };
  manifest.version = createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 20);
  db.prepare("UPDATE corpus_meta SET value=? WHERE key='manifest'").run(JSON.stringify(manifest));
  return manifest;
}
