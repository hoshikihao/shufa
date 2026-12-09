import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import local from '../tools/local-worker.mjs';

test('本地入口拒绝非回环地址及跨源假邮箱读取', async () => {
  assert.equal((await local.fetch(new Request('https://shufa.hoshikihao.com/__local/mail'), {})).status, 403);
  assert.equal((await local.fetch(new Request('http://127.0.0.1:8787/__local/mail', { headers: { Origin: 'https://other.test' } }), {})).status, 403);
});

test('本地注册使用假邮箱且禁用真实邮件与 Google 凭证', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../worker/account-schema.sql', import.meta.url), 'utf8'));
  const env = { ACCOUNT_DB: db, GOOGLE_CLIENT_ID: 'unused', GOOGLE_CLIENT_SECRET: 'unused', RESEND_API_KEY: 'unused' };
  const origin = 'http://127.0.0.1:8787';
  try {
    const config = await local.fetch(new Request(origin + '/api/auth/config'), env);
    assert.deepEqual(await config.json(), { google: false, enabled: true });
    const response = await local.fetch(new Request(origin + '/api/auth/sign-up/email', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Local reader', email: 'local@example.test', password: 'local-password-for-tests-42' })
    }), env);
    assert.equal(response.status, 200);
    const inbox = await local.fetch(new Request(origin + '/__local/mail'), env);
    assert.equal(inbox.headers.get('Cache-Control'), 'no-store');
    const messages = await inbox.json();
    assert.equal(messages.at(-1).kind, 'verify');
    assert.equal(new URL(messages.at(-1).url).origin, origin);
    assert.equal((await local.fetch(new Request(messages.at(-1).url), env)).status, 302);
  } finally { db.close(); }
});
