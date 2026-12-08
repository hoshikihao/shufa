import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { classifySource, normalizeFile, normalizeFeatured, SOURCE_COMMIT } from './normalize.mjs';
import { buildCorpus } from './database.mjs';

// node tools/corpus/import.mjs --source /path/to/source --tree /path/to/tree.json --output /path/to/new.sqlite
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, i, all) => i % 2 ? pairs : [...pairs, [value.replace(/^--/, ''), all[i + 1]]], []));
if (!args.source || !args.tree || !args.output) throw new Error('需要 --source、--tree、--output，输出路径必须尚不存在');
const tree = JSON.parse(readFileSync(args.tree));
if (tree.sha !== SOURCE_COMMIT || tree.truncated) throw new Error('文件清单不是完整固定版本');
if (existsSync(args.output) || existsSync(args.output + '.report.json')) throw new Error('输出已存在，请使用新路径');
const root = resolve(args.source), files = {}, bodies = [], quality = [];
const coverage = { body_files: 0, quality_files: 0, metadata_files: 0, verified_bytes: 0 };
for (const item of tree.tree.filter((x) => x.type === 'blob' && x.path.endsWith('.json'))) {
  const type = classifySource(item.path);
  if (type.kind === 'metadata') { coverage.metadata_files++; continue; }
  if (item.path.split('/').some((part) => part === '..') || item.path.startsWith('/')) throw new Error('不安全的源路径');
  const bytes = readFileSync(join(root, item.path));
  const sha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  if (sha !== item.sha) throw new Error('源文件校验失败：' + item.path);
  files[item.path] = item;
  coverage.verified_bytes += bytes.length;
  if (type.kind === 'quality') { quality.push(item.path); coverage.quality_files++; }
  else { bodies.push(item.path); coverage.body_files++; }
}
const featuredPath = new URL('../../site/data/anthology.json', import.meta.url);
const featuredBytes = readFileSync(featuredPath);
files['site/data/anthology.json'] = { sha: createHash('sha1').update('blob ' + featuredBytes.length + '\0').update(featuredBytes).digest('hex') };
const featuredCommit = execFileSync('git', ['log', '-1', '--format=%H', '--', 'site/data/anthology.json'], { encoding: 'utf8' }).trim();
function* records() {
  yield* normalizeFeatured(JSON.parse(featuredBytes));
  // 主体先于选本和错误标记，复用源 ID 的兼容别名指向主体版本。
  const priority = (p) => /^全唐诗\/poet\./.test(p) || /^宋词\/ci\.song\./.test(p) ? 0 : 1;
  for (const path of [...bodies.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b, 'en')), ...quality.sort()]) {
    yield* normalizeFile(path, JSON.parse(readFileSync(join(root, path))));
  }
}
const { db, report } = buildCorpus(resolve(args.output), records(), { sourceFiles: files, featuredCommit, onProgress: (p) => console.log(JSON.stringify(p)) });
report.coverage = coverage;
report.integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
report.collections = db.prepare('SELECT * FROM collections ORDER BY id').all();
report.source_id_ambiguities = db.prepare('SELECT count(*) n FROM (SELECT source_id FROM occurrences WHERE source_id IS NOT NULL GROUP BY source_id HAVING count(DISTINCT poem)>1)').get().n;
writeFileSync(args.output + '.report.json', JSON.stringify(report, null, 2), { flag: 'wx' });
db.close();
console.log(JSON.stringify(report, null, 2));
