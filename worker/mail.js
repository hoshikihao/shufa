// 仅发送账户验证/重置邮件，不发送作品。MAILER 可绑定同用途邮件服务。
export async function sendAccountMail(env, message) {
  const request = new Request('https://api.resend.com/emails', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY || ''}` },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [message.email], subject: message.kind === 'verify' ? '验证星树书房邮箱' : '重设星树书房密码',
      text: `${message.kind === 'verify' ? '点击链接验证邮箱' : '点击链接设置新密码'}：\n${message.url}\n若非本人操作，请忽略。` })
  });
  if (env.MAILER) {
    const reply = await env.MAILER.fetch(new Request('https://mail.internal/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) }));
    if (!reply.ok) throw new Error('邮件暂时发送失败');
    return;
  }
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error('账户邮件尚未配置');
  const response = await fetch(request);
  if (!response.ok) throw new Error('邮件暂时发送失败');
}
