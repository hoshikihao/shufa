import { readFileSync, appendFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { combineInserts } from './sql.mjs';

export const freeBudget = (written, accountWritten, writtenAtRefresh = written) => Math.max(0, Math.min(75000 - written, 90000 - (accountWritten + written - writtenAtRefresh)));
export function paidBudget(written, accountWritten, writtenAtRefresh, read, accountRead, readAtRefresh) {
  return {
    writes: Math.max(0, Math.min(10000000 - written, 15000000 - (accountWritten + written - writtenAtRefresh))),
    reads: Math.max(0, Math.min(1000000000 - read, 5000000000 - (accountRead + read - readAtRefresh)))
  };
}
export const conservativeUsage = (known, delta, measured) => ({
  written: Math.max(known.written + delta.written, measured.written),
  read: Math.max(known.read + delta.read, measured.read)
});
export const sameBudget = (entry, mode, day) => !!entry && (entry.mode || 'free') === mode && (mode === 'paid' || entry.day === day);
export const safeAuthExpiry = (expiration, now = Date.now()) => Date.parse(expiration || '') > now + 60000;
export function assertCapacity(bytes, mode = 'free') {
  const limit = mode === 'paid' ? 10000000000 : 500000000;
  if (!['free', 'paid'].includes(mode) || !Number.isFinite(bytes) || bytes < 0 || bytes > limit) throw new Error('容量未满足验收上限，停止导入且不发布');
}
export function assertTarget(status, metadata, expected) {
  if (status < 200 || status >= 300 || !metadata.success) throw new Error(`读取 D1 元数据失败（HTTP ${status}），请核实登录或网络后重试`);
  if (metadata.result?.name !== expected) throw new Error('远端数据库名称与批准目标不符，停止导入');
}
export function reserveWrites(batch) {
  // 普通表每行最多含四个附加索引，另计一次断点写入并至少预留1000行。
  if (batch.every(q => /^INSERT INTO (files|collections|poems|occurrences|members|aliases)\b/.test(q.sql))) return Math.max(1000, batch.length * 5 + 1);
  return Math.max(1000, Math.ceil(Buffer.byteLength(JSON.stringify(batch)) / 8));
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
  const [rootArg, journalArg, mode = 'free', maxRequestsArg] = process.argv.slice(2);
  const maxRequests = maxRequestsArg === undefined ? undefined : Number(maxRequestsArg);
  if (!rootArg || !journalArg || !['free', 'paid'].includes(mode) || (maxRequests !== undefined && (!Number.isSafeInteger(maxRequests) || maxRequests < 1))) throw new Error('用法：node tools/corpus/load-remote.mjs <发布包目录> <仓库外断点.jsonl> [free|paid] [最大批数]；Paid须先核实套餐生效');
  const root = resolve(rootArg), journal = resolve(journalArg), manifest = JSON.parse(readFileSync(join(root, 'manifest.json')));
  if (manifest.manifest.schema !== 2 || manifest.manifest.records !== 387904) throw new Error('需要已验证的全量 schema2 发布包');
  const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\/\/.*\n/, ''));
  const binding = config.d1_databases?.find(b => b.binding === 'DB');
  if (binding?.database_name !== manifest.productionChanges.database || !/^[\da-f-]{36}$/.test(binding.database_id)) throw new Error('目标数据库与已确认发布包不符');
  const account = config.account_id, fingerprint = hash(JSON.stringify(manifest.operations)), day = new Date().toISOString().slice(0, 10);
  function authHeaders() {
    const path = join(homedir(), '.wrangler/config/default.toml');
    let raw = readFileSync(path, 'utf8');
    // Wrangler可能保留尚未到期的凭证，刷新后仍须验证安全窗口。
    if (!safeAuthExpiry(raw.match(/^expiration_time\s*=\s*"([^"]+)"/m)?.[1])) {
      execFileSync('wrangler', ['whoami'], { stdio: 'ignore', timeout: 30000, env: { ...process.env, WRANGLER_LOG_PATH: join(dirname(journal), 'wrangler-logs'), WRANGLER_SEND_METRICS: 'false' } });
      raw = readFileSync(path, 'utf8');
    }
    if (!safeAuthExpiry(raw.match(/^expiration_time\s*=\s*"([^"]+)"/m)?.[1])) throw new Error('登录即将到期，已安全暂停；到期后由Wrangler刷新再继续');
    const token = raw.match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];
    if (!token || !/^[\da-f]{32}$/.test(account)) throw new Error('缺少 Wrangler 登录或账户标识');
    return { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  }
  let headers = authHeaders();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${binding.database_id}/query`;
  const metadataResponse = await fetch(endpoint.replace(/\/query$/, ''), { headers, signal: AbortSignal.timeout(30000) });
  const metadata = await metadataResponse.json();
  assertTarget(metadataResponse.status, metadata, binding.database_name);
  assertCapacity(metadata.result.file_size, mode);
  const log = value => appendFileSync(journal, JSON.stringify({ at: new Date().toISOString(), ...value }) + '\n');
  async function post(batch) {
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ batch }), signal: AbortSignal.timeout(60000) });
    const body = await response.json();
    if (!response.ok || !body.success || !body.result?.every(r => r.success)) throw new Error(JSON.stringify(body.errors || { status: response.status }));
    return body.result;
  }
  async function usage() {
    const query = 'query($account:String!,$start:Time!,$end:Time!){viewer{accounts(filter:{accountTag:$account}){d1AnalyticsAdaptiveGroups(limit:1,filter:{datetime_geq:$start,datetime_leq:$end}){sum{rowsWritten rowsRead}}}}}';
    const end = new Date(), start = mode === 'paid' ? new Date(end.getTime() - 32 * 86400000).toISOString() : day + 'T00:00:00Z';
    const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers, body: JSON.stringify({ query, variables: { account, start, end: end.toISOString() } }), signal: AbortSignal.timeout(30000) });
    const body = await r.json();
    if (!r.ok || body.errors) throw new Error('无法核实账户计量，停止导入');
    const sum = body.data.viewer.accounts[0].d1AnalyticsAdaptiveGroups[0]?.sum || { rowsWritten: 0, rowsRead: 0 };
    if (!Number.isFinite(sum.rowsWritten) || !Number.isFinite(sum.rowsRead)) throw new Error('账户计量缺失，停止导入');
    return { written: sum.rowsWritten, read: sum.rowsRead };
  }
  let history = [];
  try { history = readFileSync(journal, 'utf8').trim().split('\n').map(JSON.parse); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const previous = history.at(-1);
  if (previous?.bytes !== undefined) assertCapacity(previous.bytes, mode);
  assertCapacity((await post([{ sql: 'SELECT 1' }]))[0].meta?.size_after, mode);
  let written = sameBudget(previous, mode, day) ? previous.written || 0 : 0, read = sameBudget(previous, mode, day) ? previous.read || 0 : 0;
  const initialUsage = await usage();
  const known = sameBudget(previous, mode, day) ? previous.accountEstimate || previous.reservedAccount || { written: 0, read: 0 } : { written: 0, read: 0 };
  if (mode === 'paid') {
    const scopes = new Map();
    for (const e of history.filter(e => e.status === 'committed')) {
      const key = e.mode === 'paid' ? 'paid' : e.day;
      scopes.set(key, Math.max(scopes.get(key) || 0, e.written || 0));
    }
    // 全部已知项目写入作保守下界，不因平台快照滞后而遗失。
    known.written = Math.max(known.written, [...scopes.values()].reduce((a, b) => a + b, 0));
  }
  const initialEstimate = conservativeUsage(known, { written: 0, read: 0 }, initialUsage);
  let accountWritten = initialEstimate.written, accountRead = initialEstimate.read;
  const tables = (await post([{ sql: "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*'" }]))[0].results;
  let checkpoint = tables.length ? JSON.parse((await post([{ sql: "SELECT value FROM corpus_meta WHERE key='import_progress'" }]))[0].results[0]?.value || 'null') : null;
  if (tables.length && checkpoint?.fingerprint !== fingerprint) throw new Error('远端不是本次导入断点，停止写入');
  if (checkpoint?.mode === 'paid' && mode !== 'paid') throw new Error('Paid断点必须沿用显式Paid模式，禁止重置为Free预算');
  if (previous?.status === 'pending') {
    if ((previous.mode || 'free') !== mode) throw new Error('先以原模式确认未完成事务，禁止同时切换预算模式');
    if (checkpoint?.attempt !== previous.checkpoint.attempt) throw new Error('上次写入结果未确认；请只读核查断点，禁止盲目重试');
    written = sameBudget(previous, mode, day) ? previous.reserved : 0;
    read = sameBudget(previous, mode, day) ? previous.reservedRead || 0 : 0;
    if (checkpoint.reservedAccount) { accountWritten = Math.max(accountWritten, checkpoint.reservedAccount.written); accountRead = Math.max(accountRead, checkpoint.reservedAccount.read); }
    log({ status: 'committed', checkpoint, mode, day, written, read, accountEstimate: { written: accountWritten, read: accountRead }, recovered: true });
  } else if (checkpoint && checkpoint.attempt !== previous?.checkpoint?.attempt) {
    if (sameBudget(checkpoint, mode, day)) {
      written = Math.max(written, checkpoint.reserved); read = Math.max(read, checkpoint.reservedRead || 0);
      if (checkpoint.reservedAccount) { accountWritten = Math.max(accountWritten, checkpoint.reservedAccount.written); accountRead = Math.max(accountRead, checkpoint.reservedAccount.read); }
    }
  }
  let writtenAtRefresh = written, readAtRefresh = read;
  function hasBudget(reserve) {
    if (mode === 'free') return freeBudget(written, accountWritten, writtenAtRefresh) >= reserve;
    const remaining = paidBudget(written, accountWritten, writtenAtRefresh, read, accountRead, readAtRefresh);
    return remaining.writes >= reserve && remaining.reads >= 1000000;
  }
  async function commit(queries, next, reserve) {
    headers = authHeaders(); // 每批写入前检查，且在记录pending之前暂停。
    const transport = mode === 'paid' ? combineInserts(queries) : queries;
    if (transport.length > 800) throw new Error('合并后语句过多，未提交本批');
    const reservedAccount = conservativeUsage({ written: accountWritten, read: accountRead }, { written: written - writtenAtRefresh + reserve, read: read - readAtRefresh + 1000000 }, { written: 0, read: 0 });
    const value = { fingerprint, cursor: next, attempt: randomUUID(), mode, day, reserved: written + reserve, reservedRead: read + 1000000, reservedAccount };
    log({ status: 'pending', checkpoint: value, mode, day, written, read, reserved: value.reserved, reservedRead: value.reservedRead, reservedAccount });
    const result = await post([...transport, { sql: "INSERT INTO corpus_meta(key,value) VALUES('import_progress',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params: [JSON.stringify(value)] }]);
    if (result.some(r => !Number.isFinite(r.meta?.rows_written) || !Number.isFinite(r.meta?.rows_read))) throw new Error('缺少读写计量；已停止，保留待核查断点');
    written += result.reduce((n, r) => n + r.meta.rows_written, 0);
    read += result.reduce((n, r) => n + r.meta.rows_read, 0);
    checkpoint = value;
    const bytes = result.at(-1).meta.size_after;
    const accountEstimate = conservativeUsage({ written: accountWritten, read: accountRead }, { written: written - writtenAtRefresh, read: read - readAtRefresh }, { written: 0, read: 0 });
    log({ status: 'committed', checkpoint, mode, day, written, read, bytes, accountEstimate });
    assertCapacity(bytes, mode);
    await delay(300);
    return bytes;
  }
  if (!checkpoint) {
    if (!hasBudget(1000)) throw new Error('当前计量预算不足，未创建数据表');
    const schemaBytes = readFileSync(join(root, 'import', manifest.operations[0].file));
    if (hash(schemaBytes) !== manifest.operations[0].sha256) throw new Error('结构分片哈希不一致');
    const schema = schemaBytes.toString().split(';').map(sql => ({ sql: sql.trim() })).filter(q => q.sql);
    await commit(schema, { op: 1, offset: 0 }, 1000);
  }
  let requests = 0, bytes, pauseReason = 'budget';
  for (const batch of batches(packageRows(root, manifest, checkpoint.cursor), mode === 'paid' ? 5000 : 40, mode === 'paid' ? 2000000 : 400000)) {
    if (maxRequests && requests >= maxRequests) { pauseReason = 'batch-limit'; break; }
    if (mode === 'free' && new Date().toISOString().slice(0, 10) !== day) { pauseReason = 'utc-boundary'; break; }
    const reserve = reserveWrites(batch);
    if (!hasBudget(reserve)) break;
    bytes = await commit(batch.map(({ sql, params }) => ({ sql, ...(params ? { params } : {}) })), batch.at(-1).next, reserve);
    if (++requests % 25 === 0) {
      headers = authHeaders();
      const measured = await usage(), estimate = conservativeUsage({ written: accountWritten, read: accountRead }, { written: written - writtenAtRefresh, read: read - readAtRefresh }, measured);
      accountWritten = estimate.written; accountRead = estimate.read; writtenAtRefresh = written; readAtRefresh = read;
      log({ status: 'committed', checkpoint, mode, day, written, read, bytes, accountEstimate: estimate, refreshed: true });
      console.log({ mode, requests, written, read, bytes, accountEstimate: estimate, cursor: checkpoint.cursor });
    }
  }
  console.log({ status: checkpoint.cursor.op >= manifest.operations.length - 1 ? 'awaiting-verification' : 'paused-at-' + pauseReason, mode, day, written, read, bytes, cursor: checkpoint.cursor });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error.message); process.exitCode = 1; });
