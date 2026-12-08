import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { insertSql, combineInserts } from '../tools/corpus/sql.mjs';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('本地批量导入保留引号、换行、罕见字、二进制和NULL', () => {
  const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE sample(a TEXT,b BLOB,c INTEGER,d TEXT)');
  const text = "O'Brien\n𠮷；SELECT 1;", bytes = new Uint8Array([0, 39, 255, 10]);
  const sql = insertSql('sample', [text, bytes, 3, null]);
  assert.equal(sql.includes('\n'), false);
  db.exec(sql);
  const row = db.prepare('SELECT * FROM sample').get();
  assert.equal(row.a, text); assert.deepEqual(row.b, bytes); assert.equal(row.c, 3); assert.equal(row.d, null);
  db.close();
});

test('合并生成的INSERT保持数据和顺序，受SQL长度限制且不跨参数断点', () => {
  const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE poems(a TEXT,b BLOB,c INTEGER,d TEXT)');
  const rows = Array.from({ length: 1000 }, (_, i) => ({ sql: insertSql('poems', ["𠮷 O'Brien\n" + i, new Uint8Array([0, 255]), i, null]) }));
  const combined = combineInserts(rows);
  assert.ok(combined.length < rows.length / 10);
  assert.ok(combined.every(q => Buffer.byteLength(q.sql) <= 95000));
  combined.forEach(q => db.exec(q.sql));
  const actual = db.prepare('SELECT * FROM poems ORDER BY c').all();
  assert.equal(actual.length, 1000);
  assert.equal(actual[999].a, "𠮷 O'Brien\n999");
  assert.deepEqual(actual[0].b, new Uint8Array([0, 255]));
  assert.equal(actual[0].d, null);
  const checkpoint = { sql: 'INSERT INTO corpus_meta VALUES(?,?)', params: ['progress', 'value'] };
  assert.deepEqual(combineInserts([rows[0], checkpoint, rows[1]]), [rows[0], checkpoint, rows[1]]);
  assert.equal(rows[0].sql, insertSql('poems', ["𠮷 O'Brien\n0", new Uint8Array([0, 255]), 0, null]));
  assert.throws(() => combineInserts([{ sql: insertSql('poems', ['a'.repeat(50000)]) }]), /SQL.*长度/);
  db.close();
});

test('旧版源库在初始化 D1 之前拒绝，不留下部分导入状态', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'shufa-old-source-'));
  const filename = join(scratch, 'schema1.sqlite'), state = join(scratch, 'state');
  const source = new DatabaseSync(filename);
  source.exec('CREATE TABLE corpus_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  source.prepare('INSERT INTO corpus_meta VALUES(?,?)').run('manifest', JSON.stringify({ schema: 1 }));
  source.close();
  const result = spawnSync(process.execPath, ['tools/corpus/load-local.mjs', filename, state], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /源库 schema 必须为 2/);
  assert.equal(existsSync(state), false);
});
