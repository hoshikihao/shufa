import test from 'node:test';
import assert from 'node:assert/strict';
import { batches, freeBudget, packageRows, assertCapacity, assertTarget, reserveWrites } from '../tools/corpus/load-remote.mjs';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

test('免费导入同时遵守自身预算和账户总量，并留出余量', () => {
  assert.equal(freeBudget(0, 28), 75000);
  assert.equal(freeBudget(74000, 80000), 1000);
  assert.equal(freeBudget(100, 95000), 0);
});

test('刷新账户用量后，每个批次都计入刷新以来的自身增量', () => {
  assert.equal(freeBudget(9000, 85000, 5000), 1000);
  assert.equal(freeBudget(10000, 85000, 5000), 0);
});

test('容量守卫拒绝超限和缺失计量，包括恢复时重新读取的大小', () => {
  assert.doesNotThrow(() => assertCapacity(500000000));
  assert.throws(() => assertCapacity(500000001), /容量/);
  assert.throws(() => assertCapacity(undefined), /容量/);
});

test('认证或请求失败不误报为数据库名称变化，其他目标仍拒绝', () => {
  assert.throws(() => assertTarget(401, { success: false }, 'approved'), /HTTP 401/);
  assert.throws(() => assertTarget(200, { success: true, result: { name: 'other' } }, 'approved'), /批准目标/);
  assert.doesNotThrow(() => assertTarget(200, { success: true, result: { name: 'approved' } }, 'approved'));
});

test('普通表按行与索引预留预算，长正文不放大计量，全文索引另留余量', () => {
  const long = 'a'.repeat(200000);
  assert.equal(reserveWrites([{ sql: 'INSERT INTO poems VALUES(?)', params: [long] }]), 1000);
  assert.ok(freeBudget(73800, 74000) >= reserveWrites([{ sql: 'INSERT INTO poems VALUES(?)', params: [long] }]));
  assert.ok(reserveWrites([{ sql: 'INSERT INTO poem_search(rowid,body) VALUES(?,?)', params: [1, long] }]) > 1000);
});

test('分批保持断点顺序，限制请求大小，不跳过未提交记录', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ sql: 'SELECT ' + i, next: { op: 1, offset: i + 1 } }));
  const list = [...batches(rows, 2, 1000)];
  assert.deepEqual(list.map(b => b.length), [2, 2, 1]);
  assert.deepEqual(list[0].at(-1).next, { op: 1, offset: 2 });
  assert.deepEqual(list.flat(), rows);
  assert.equal([...batches(rows, 40, 60)].length, 5);
});

test('续传从已确认行继续，拒绝损坏分片，验收前不写版本标识', () => {
  const root = mkdtempSync(join(tmpdir(), 'shufa-package-'));
  mkdirSync(join(root, 'import'));
  const sql = 'SELECT 1;\nSELECT 2;\n';
  writeFileSync(join(root, 'import', 'data.sql'), sql);
  const manifest = { operations: [{}, { file: 'data.sql', type: 'sql', sha256: createHash('sha256').update(sql).digest('hex') }, { releaseGate: true }] };
  const rows = [...packageRows(root, manifest, { op: 1, offset: 1 })];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sql, 'SELECT 2;');
  assert.deepEqual(rows[0].next, { op: 2, offset: 0 });
  writeFileSync(join(root, 'import', 'data.sql'), 'SELECT 3;');
  assert.throws(() => [...packageRows(root, manifest, { op: 1, offset: 0 })], /哈希不一致/);
});
