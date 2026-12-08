import { readFileSync, appendFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';

export const freeBudget = (written, accountWritten, writtenAtRefresh = written) => Math.max(0, Math.min(75000 - written, 90000 - (accountWritten + written - writtenAtRefresh)));
export function assertCapacity(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0 || bytes > 500000000) throw new Error('容量未满足验收上限，停止导入且不发布');
}
export function assertTarget(status, metadata, expected) {
  if (status < 200 || status >= 300 || !metadata.success) throw new Error(`读取 D1 元数据失败（HTTP ${status}），请核实登录或网络后重试`);
  if (metadata.result?.name !== expected) throw new Error('远端数据库名称与批准目标不符，停止导入');
}
export function reserveWrites(batch) {
  // 普通表每行最多含四个附加索引，40条及断点写入以1000行留余量。
  if (batch.every(q => /^INSERT INTO (files|collections|poems|occurrences|members|aliases)\b/.test(q.sql))) return 1000;
  return Math.min(50000, Math.max(1000, Math.ceil(Buffer.byteLength(JSON.stringify(batch)) / 8)));
}
export function* batches(rows, maxQueries = 40, maxBytes = 400000) {
  let batch = [], bytes = 0;
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row));
    if (batch.length && (batch.length === maxQueries || bytes + size > maxBytes)) { yield batch; batch = []; bytes = 0; }
    if (size > maxBytes) throw new Error('单条导入请求过大');
    batch.push(row); bytes += size;
  }
  if (batch.length) yield batch;
}
const hash = (value) => createHash('sha256').update(value).digest('hex');
export function* packageRows(root, manifest, start) {
  for (let op = start.op; op < manifest.operations.length; op++) {
    const item = manifest.operations[op];
    if (item.releaseGate) return; // 验收后才允许另外写入正式版本标识。
    const bytes = readFileSync(join(root, 'import', item.file));
    if (hash(bytes) !== item.sha256) throw new Error('分片哈希不一致：' + item.file);
    const rows = item.type === 'bound' ? [JSON.parse(bytes)] : bytes.toString().split('\n').filter(Boolean).map(sql => ({ sql }));
    for (let offset = op === start.op ? start.offset : 0; offset < rows.length; offset++) {
      yield { ...rows[offset], next: offset + 1 === rows.length ? { op: op + 1, offset: 0 } : { op, offset: offset + 1 } };
    }
  }
}

async function main() {
  const [rootArg, journalArg] = process.argv.slice(2);
  if (!rootArg || !journalArg) throw new Error('用法：node tools/corpus/load-remote.mjs <发布包目录> <仓库外断点.jsonl>');
  const root = resolve(rootArg), journal = resolve(journalArg), manifest = JSON.parse(readFileSync(join(root, 'manifest.json')));
  if (manifest.manifest.schema !== 2 || manifest.manifest.records !== 387904) throw new Error('需要已验证的全量 schema2 发布包');
  const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\/\/.*\n/, ''));
  const binding = config.d1_databases?.find(b => b.binding === 'DB');
  if (binding?.database_name !== manifest.productionChanges.database || !/^[\da-f-]{36}$/.test(binding.database_id)) throw new Error('目标数据库与已确认发布包不符');
  const account = config.account_id, fingerprint = hash(JSON.stringify(manifest.operations)), day = new Date().toISOString().slice(0, 10);
  // 由现有 Wrangler 核实并按需刷新登录，不自行处理 OAuth 刷新凭证。
  execFileSync('wrangler', ['whoami'], { stdio: 'ignore', timeout: 30000, env: { ...process.env, WRANGLER_LOG_PATH: join(dirname(journal), 'wrangler-logs'), WRANGLER_SEND_METRICS: 'false' } });
  const token = readFileSync(join(homedir(), '.wrangler/config/default.toml'), 'utf8').match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];
  if (!token || !/^[\da-f]{32}$/.test(account)) throw new Error('缺少 Wrangler 登录或账户标识');
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${binding.database_id}/query`;
  const metadataResponse = await fetch(endpoint.replace(/\/query$/, ''), { headers, signal: AbortSignal.timeout(30000) });
  const metadata = await metadataResponse.json();
  assertTarget(metadataResponse.status, metadata, binding.database_name);
  assertCapacity(metadata.result.file_size);
  const log = value => appendFileSync(journal, JSON.stringify({ at: new Date().toISOString(), ...value }) + '\n');
  async function post(batch) {
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ batch }), signal: AbortSignal.timeout(60000) });
    const body = await response.json();
    if (!response.ok || !body.success || !body.result?.every(r => r.success)) throw new Error(JSON.stringify(body.errors || { status: response.status }));
    return body.result;
  }
  async function usage() {
    const query = 'query($account:String!,$start:Time!,$end:Time!){viewer{accounts(filter:{accountTag:$account}){d1AnalyticsAdaptiveGroups(limit:1,filter:{datetime_geq:$start,datetime_leq:$end}){sum{rowsWritten}}}}}';
    const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers, body: JSON.stringify({ query, variables: { account, start: day + 'T00:00:00Z', end: new Date().toISOString() } }), signal: AbortSignal.timeout(30000) });
    const body = await r.json();
    if (!r.ok || body.errors) throw new Error('无法核实账户当日额度，停止导入');
    return body.data.viewer.accounts[0].d1AnalyticsAdaptiveGroups[0]?.sum.rowsWritten || 0;
  }
  let previous;
  try { previous = JSON.parse(readFileSync(journal, 'utf8').trim().split('\n').at(-1)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous?.bytes !== undefined) assertCapacity(previous.bytes);
  assertCapacity((await post([{ sql: 'SELECT 1' }]))[0].meta?.size_after);
  let written = previous?.day === day ? previous.written || 0 : 0, accountWritten = await usage();
  const tables = (await post([{ sql: "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*'" }]))[0].results;
  let checkpoint = tables.length ? JSON.parse((await post([{ sql: "SELECT value FROM corpus_meta WHERE key='import_progress'" }]))[0].results[0]?.value || 'null') : null;
  if (tables.length && checkpoint?.fingerprint !== fingerprint) throw new Error('远端不是本次导入断点，停止写入');
  if (previous?.status === 'pending') {
    if (checkpoint?.attempt !== previous.checkpoint.attempt) throw new Error('上次写入结果未确认；请只读核查断点，禁止盲目重试');
    written = previous.day === day ? previous.reserved : 0;
    log({ status: 'committed', checkpoint, day, written, recovered: true });
  } else if (checkpoint && checkpoint.attempt !== previous?.checkpoint?.attempt) {
    written = checkpoint.day === day ? Math.max(written, checkpoint.reserved) : written;
  }
  let writtenAtRefresh = written;
  async function commit(queries, next, reserve) {
    const value = { fingerprint, cursor: next, attempt: randomUUID(), day, reserved: written + reserve };
    log({ status: 'pending', checkpoint: value, day, written, reserved: value.reserved });
    const result = await post([...queries, { sql: "INSERT INTO corpus_meta(key,value) VALUES('import_progress',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params: [JSON.stringify(value)] }]);
    if (result.some(r => !Number.isFinite(r.meta?.rows_written))) throw new Error('缺少写入计量；已停止，保留待核查断点');
    written += result.reduce((n, r) => n + r.meta.rows_written, 0);
    checkpoint = value;
    const bytes = result.at(-1).meta.size_after;
    log({ status: 'committed', checkpoint, day, written, bytes });
    assertCapacity(bytes);
    await delay(300);
    return bytes;
  }
  if (!checkpoint) {
    if (freeBudget(written, accountWritten) < 1000) throw new Error('今日免费额度不足，未创建数据表');
    const schemaBytes = readFileSync(join(root, 'import', manifest.operations[0].file));
    if (hash(schemaBytes) !== manifest.operations[0].sha256) throw new Error('结构分片哈希不一致');
    const schema = schemaBytes.toString().split(';').map(sql => ({ sql: sql.trim() })).filter(q => q.sql);
    await commit(schema, { op: 1, offset: 0 }, 1000);
  }
  let requests = 0, bytes;
  for (const batch of batches(packageRows(root, manifest, checkpoint.cursor))) {
    if (new Date().toISOString().slice(0, 10) !== day) break;
    const reserve = reserveWrites(batch);
    if (freeBudget(written, accountWritten, writtenAtRefresh) < reserve) break;
    bytes = await commit(batch.map(({ sql, params }) => ({ sql, ...(params ? { params } : {}) })), batch.at(-1).next, reserve);
    if (++requests % 25 === 0) { accountWritten = await usage(); writtenAtRefresh = written; console.log({ requests, written, bytes, cursor: checkpoint.cursor }); }
  }
  console.log({ status: checkpoint.cursor.op >= manifest.operations.length - 1 ? 'awaiting-verification' : 'paused-at-free-budget', day, written, bytes, cursor: checkpoint.cursor });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
