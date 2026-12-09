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
