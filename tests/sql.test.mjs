import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { insertSql } from '../tools/corpus/sql.mjs';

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
