import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { schemaStatements } from './works-fixture.mjs';
import worker from '../worker/index.js';
import { createAuth, requireAccount } from '../worker/auth.js';

// 若移除邮箱验证、一次性消费或会话撤销，这些真实认证请求必须失败。
const origin = 'https://shufa.test';
const password = 'local-test-password-42';
async function fixture(google = false) {
  const messages = [];
  const runtime = process.env.SHUFA_AUTH_BUNDLE ? await import(process.env.SHUFA_MINIFLARE_MODULE) : null;
  const mf = runtime ? new runtime.Miniflare(runtime.convertV4MiniflareOptions({ modules: true, modulesRoot: new URL('.', 'file://' + process.env.SHUFA_AUTH_BUNDLE).pathname, scriptPath: process.env.SHUFA_AUTH_BUNDLE, compatibilityDate: '2026-10-01', compatibilityFlags: ['nodejs_compat'], d1Databases: ['ACCOUNT_DB'], r2Buckets: ['WORK_IMAGES'], bindings: { AUTH_URL: origin, AUTH_SECRET: 'test-only-secret-with-at-least-32-characters', MAIL_FROM: 'test@shufa.test' }, serviceBindings: { MAILER: async request => { messages.push(await request.json()); return Response.json({id:'local'}); } } })) : null;
  const db = mf ? await mf.getD1Database('ACCOUNT_DB') : new DatabaseSync(':memory:');
  try { for (const sql of schemaStatements(readFileSync(new URL('../worker/account-schema.sql', import.meta.url), 'utf8'))) await db.exec(sql); } catch (e) { if (mf) await mf.dispose(); throw e; }
  const env = { ...(google ? { GOOGLE_CLIENT_ID:'local-client', GOOGLE_CLIENT_SECRET:'local-secret' } : {}), ACCOUNT_DB: db, AUTH_URL: origin, AUTH_SECRET: 'test-only-secret-with-at-least-32-characters',
    MAILER: { async fetch(request) { messages.push(await request.json()); return Response.json({ id: 'local' }); } }, MAIL_FROM: 'test@shufa.test' };
  const nativeAuth = createAuth(env);
  await nativeAuth.$context;
  const auth = mf ? { options: nativeAuth.options, handler: async request => mf.dispatchFetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), redirect: 'manual', ...(request.body ? { body: await request.text() } : {}) }) } : nativeAuth;
  const call = (path, body, cookie, ip = '192.0.2.1') => auth.handler(new Request(origin + '/api/auth' + path, {
    method: body ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...(cookie ? { Cookie: cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  }));
  const signup = (email = 'reader@example.com') => call('/sign-up/email', { name: '书友', email, password });
  // Worker 的 ctx.waitUntil 允许邮件晚于 HTTP 响应完成，等待发送器而非猜响应时序。
  const mail = async kind => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const message = messages.findLast(m => m.kind === kind);
      if (message) return message;
      await setTimeout(20);
    }
    assert.fail('账户邮件交给发送器');
  };
  const verify = async () => {
    const message = await mail('verify');
    return auth.handler(new Request(message.url));
  };
  const photos = new Map();
  env.WORK_IMAGES = {
    async put(key, body) { photos.set(key, { body }); },
    async get(key) { return photos.get(key); },
    async delete(key) { photos.delete(key); }
  };
  const profile = (cookie, body, image, source = origin) => {
    const payload = JSON.stringify(body);
    const headers = { Origin: source, Cookie: cookie, ...(body ? { 'Content-Length': String(Buffer.byteLength(payload)), 'Content-Type': 'application/json' } : {}) };
    const req = new Request(origin + (image || '/api/auth/profile'), { method: body ? 'POST' : 'GET', headers, body: payload });
    return mf ? auth.handler(req) : worker.fetch(req, env, { waitUntil() {} });
  };
  return { db, env, auth, call, signup, verify, mail, messages, profile, close: () => mf ? mf.dispose() : db.close() };
}

test('未验证邮箱不能登录或访问私有作品，验证后可取得会话', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.signup()).status, 200);
    assert.equal((await f.call('/sign-in/email', { email: 'reader@example.com', password })).status, 403);
    await assert.rejects(requireAccount(new Request(origin + '/api/works'), f.env), e => e.status === 401);
    await f.verify();
    const login = await f.call('/sign-in/email', { email: 'reader@example.com', password });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/i);
    const account = await requireAccount(new Request(origin + '/api/works', { headers: { Cookie: cookie } }), f.env);
    assert.equal(typeof account.userId, 'string');
  } finally { await f.close(); }
});

test('密码重置令牌并发消费只有一次成功，并撤销旧会话', async () => {
  const f = await fixture();
  try {
    await f.signup(); await f.verify();
    const login = await f.call('/sign-in/email', { email: 'reader@example.com', password });
    const cookie = login.headers.get('set-cookie');
    assert.equal((await f.call('/request-password-reset', { email: 'reader@example.com', redirectTo: origin + '/works.html' })).status, 200);
    const message = await f.mail('reset');
    assert.ok(message);
    // 重置邮件 URL 的路径末段是令牌，不输出它。
    const token = new URL(message.url).pathname.split('/').at(-1);
    const responses = await Promise.all(Array.from({ length: 4 }, () => f.call('/reset-password', { token, newPassword: 'another-local-password-42' })));
    assert.equal(responses.filter(r => r.status === 200).length, 1);
    await assert.rejects(requireAccount(new Request(origin + '/api/works', { headers: { Cookie: cookie } }), f.env), e => e.status === 401);
    assert.equal((await f.call('/sign-in/email', { email: 'reader@example.com', password })).status, 401);
  } finally { await f.close(); }
});

test('数据库限流在并发请求下限制发送，避免跨 isolate 内存计数失效', async () => {
  const f = await fixture();
  try {
    const replies = await Promise.all(Array.from({ length: 12 }, () => f.call('/request-password-reset', { email: 'absent@example.com', redirectTo: origin + '/works.html' })));
    assert.ok(replies.some(r => r.status === 429));
    assert.ok(replies.filter(r => r.status === 200).length <= 3);
  } finally { await f.close(); }
});

test('账户关联要求显式登录，未知账户和错误 origin 均不能取得会话', async () => {
  const f = await fixture();
  try {
    assert.equal(f.auth.options.account.accountLinking.disableImplicitLinking, true);
    assert.equal(f.auth.options.account.accountLinking.allowDifferentEmails, false);
    const response = await f.auth.handler(new Request(origin + '/api/auth/sign-up/email', { method: 'POST', headers: { Origin: 'https://other.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x', email: 'x@example.com', password }) }));
    assert.equal(response.status, 403);
    const replies = await Promise.all(Array.from({ length: 2 }, () => f.signup('same@example.com')));
    assert.ok(replies.every(r => r.status === 200));
    const row = f.db instanceof DatabaseSync ? f.db.prepare('SELECT count(*) n FROM user WHERE email=?').get('same@example.com') : await f.db.prepare('SELECT count(*) n FROM user WHERE email=?').bind('same@example.com').first();
    assert.equal(row.n, 1);
  } finally { await f.close(); }
});

test('本地 provider 边界验证：禁止同邮箱隐式关联，显式绑定归属正确，未验证身份不能登录', { skip: !!process.env.SHUFA_AUTH_BUNDLE }, async()=>{
 const f=await fixture(true);try{
  let verified=true,email='reader@example.com';
  const context=await f.auth.$context;
  // 只替代第三方身份验证边界；账户建立、关联和会话均走真实 Better Auth 路由与数据库。
  const provider=context.socialProviders.find(p=>p.id==='google');assert.ok(provider);
  provider.options.verifyIdToken=async token=>token==='local-provider-token';
  provider.getUserInfo=async()=>({user:{id:'google-local-id',name:'Local provider',email,emailVerified:verified},data:{sub:'google-local-id'}});
  await f.signup();await f.verify();
  const social={provider:'google',idToken:{token:'local-provider-token'},callbackURL:origin+'/works.html'};
  const implicit=await f.call('/sign-in/social',social);assert.notEqual(implicit.status,200);assert.equal(f.db.prepare("SELECT count(*) n FROM account WHERE providerId='google'").get().n,0);
  const login=await f.call('/sign-in/email',{email,password}),cookie=login.headers.get('set-cookie');
  const owner=f.db.prepare('SELECT id FROM user WHERE email=?').get(email).id;
  const linked=await f.call('/link-social',social,cookie);assert.equal(linked.status,200,await linked.clone().text());
  assert.equal(f.db.prepare("SELECT userId FROM account WHERE providerId='google'").get().userId,owner);
  const again=await f.call('/sign-in/social',social);assert.equal(again.status,200,await again.clone().text());
  assert.equal((await again.json()).user.id,owner);
  verified=false;email='unverified@example.com';
  provider.getUserInfo=async()=>({user:{id:'unverified-google-id',name:'Unverified',email,emailVerified:false},data:{sub:'unverified-google-id'}});
  const rejected=await f.call('/sign-in/social',social);assert.notEqual(rejected.status,200);assert.equal(rejected.headers.get('set-cookie'),null);
 }finally{await f.close();}
});

test('个人资料按登录身份隔离，修改昵称保留头像，恢复默认后旧地址失效', async () => {
  const f = await fixture();
  try {
    await f.signup(); await f.verify();
    const login = await f.call('/sign-in/email', { email: 'reader@example.com', password });
    const cookie = login.headers.get('set-cookie');
    const account = (await login.json()).user.id;
    const data = { account, name: '小楷' };
    assert.equal((await f.profile(cookie, { ...data, account: 'other' })).status, 409);
    assert.equal((await f.profile(cookie, data, null, 'https://other.test')).status, 403);
    assert.equal((await f.profile(cookie, { ...data, name: ' ' })).status, 400);
    assert.equal((await f.profile(cookie, { ...data, photo: 'AAAA' })).status, 400);
    const jpeg = readFileSync(new URL('../site/assets/share-card.jpg', import.meta.url));
    const saved = await f.profile(cookie, { ...data, photo: jpeg.toString('base64') });
    assert.equal(saved.status, 200);
    const { image } = await saved.json();
    const avatar = await f.profile(cookie, undefined, image);
    assert.deepEqual(Buffer.from(await avatar.arrayBuffer()), jpeg);
    assert.equal((await f.profile('', undefined, image)).status, 401);
    const renamed = await f.profile(cookie, { ...data, name: '山水' });
    assert.equal((await renamed.json()).image, image);
    assert.equal((await (await f.call('/get-session', undefined, cookie)).json()).user.name, '山水');
    assert.equal((await f.profile(cookie, { ...data, photo: null })).status, 200);
    assert.equal((await f.profile(cookie, undefined, image)).status, 404);
  } finally { await f.close(); }
});
