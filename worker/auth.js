import { betterAuth } from 'better-auth';
import { sendAccountMail } from './mail.js';

export class AccountError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function createAuth(env, ctx) {
  if (!env.ACCOUNT_DB || !env.AUTH_URL || !env.AUTH_SECRET) throw new AccountError('账户服务尚未配置', 503);
  return betterAuth({
    appName: '星树书房', baseURL: env.AUTH_URL, basePath: '/api/auth', secret: env.AUTH_SECRET,
    database: env.ACCOUNT_DB,
    telemetry: { enabled: false },
    trustedOrigins: [new URL(env.AUTH_URL).origin],
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      ...(ctx ? { backgroundTasks: { handler: promise => ctx.waitUntil(promise) } } : {}) },
    emailAndPassword: { enabled: true, requireEmailVerification: true, minPasswordLength: 12, maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, url }) => sendAccountMail(env, { kind: 'reset', email: user.email, url }) },
    emailVerification: { sendOnSignUp: true, sendOnSignIn: true, autoSignInAfterVerification: false,
      sendVerificationEmail: ({ user, url }) => sendAccountMail(env, { kind: 'verify', email: user.email, url }) },
    socialProviders: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? {
      google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, requireEmailVerification: true }
    } : {},
    account: { encryptOAuthTokens: true, accountLinking: { enabled: true, disableImplicitLinking: true, requireLocalEmailVerified: true, allowDifferentEmails: false } },
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 60, customRules: {
      '/sign-in/email': { window: 60, max: 5 }, '/sign-up/email': { window: 60, max: 3 },
      '/request-password-reset': { window: 60, max: 3 }, '/send-verification-email': { window: 60, max: 3 }
    } },
    logger: { disabled: true }
  });
}

export async function requireAccount(request, env, ctx) {
  const session = await createAuth(env, ctx).api.getSession({ headers: request.headers });
  if (!session?.user?.emailVerified) throw new AccountError('请先登录已验证的账户', 401);
  return { userId: session.user.id };
}

const avatarPath = '/api/auth/avatar/';
const avatarPattern = /^\/api\/auth\/avatar\/[a-f0-9-]{36}$/;
export async function handleProfile(request, env, ctx) {
  const auth = createAuth(env, ctx);
  const { user } = await auth.api.getSession({ headers: request.headers }) || {};
  if (!user?.emailVerified) throw new AccountError('请重新登录', 401);
  const path = new URL(request.url).pathname;
  const key = image => 'avatars/' + user.id + '/' + image.slice(avatarPath.length);
  const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  if (request.method === 'GET' && avatarPattern.test(path)) {
    const file = path === user.image && await env.WORK_IMAGES.get(key(path));
    if (!file) throw new AccountError('头像不存在', 404);
    return new Response(file.body, { headers: { ...headers, 'Content-Type': 'image/jpeg' } });
  }
  if (path !== '/api/auth/profile' || request.method !== 'POST') throw new AccountError('请求方式不正确', 405);
  if (request.headers.get('Origin') !== env.AUTH_URL) throw new AccountError('请求来源不正确', 403);
  const size = Number(request.headers.get('Content-Length'));
  if (!size || size > 200000) throw new AccountError('请重新选择头像', 413);
  const { account, name, photo } = await request.json().catch(() => null) || {};
  if (account !== user.id) throw new AccountError('账户已切换，请刷新后重试', 409);
  if (typeof name !== 'string' || !name.trim() || name.length > 24 || /[\x00-\x1f]/.test(name)) throw new AccountError('请输入 1 至 24 个字符的昵称');
  const body = { name: name.trim() };
  if (photo === null) body.image = null;
  else if (photo !== undefined) {
    let bytes;
    try { bytes = Uint8Array.from(atob(photo), c => c.charCodeAt(0)); } catch {}
    if (!bytes || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) throw new AccountError('请使用有效的头像图片');
    body.image = avatarPath + crypto.randomUUID();
    await env.WORK_IMAGES.put(key(body.image), bytes);
  }
  try {
    await auth.api.updateUser({ headers: request.headers, body });
  } catch (error) {
    if (body.image) await env.WORK_IMAGES.delete(key(body.image));
    throw error;
  }
  if (photo !== undefined && avatarPattern.test(user.image)) ctx.waitUntil(env.WORK_IMAGES.delete(key(user.image)));
  return Response.json({ name: body.name, image: photo === undefined ? user.image : body.image }, { headers });
}
