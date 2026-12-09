import worker from '../worker/index.js';

// 仅供本地验证；不持久保存邮件或认证密钥，不调用外部发送器。
const messages = [];
let secret;
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        (request.headers.get('Origin') && request.headers.get('Origin') !== url.origin)) {
      return new Response('Local requests only', { status: 403 });
    }
    if (url.pathname === '/__local/mail') {
      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
      return Response.json(messages, { headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    secret ||= crypto.randomUUID() + crypto.randomUUID();
    return worker.fetch(request, { ...env, AUTH_URL: url.origin, AUTH_SECRET: secret,
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', RESEND_API_KEY: '', MAIL_FROM: 'local@example.test',
      MAILER: { async fetch(mail) {
        messages.push(await mail.json());
        return Response.json({ id: 'local' });
      } }
    }, ctx);
  }
};
