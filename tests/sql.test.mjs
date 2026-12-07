import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { insertSql } from '../tools/corpus/sql.mjs';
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
