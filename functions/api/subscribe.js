import {
  escapeHtml,
  jsonResponse,
  normalizeEmail,
  signToken,
} from '../_lib/subscribe.js';

const TOKEN_TTL_SECONDS = 86400; // 24 hours
const DEFAULT_SITE_URL = 'https://aozhang.blog';
const DEFAULT_FROM = '野文 | Follow the Skyline <noreply@aozhang.blog>';

export async function onRequestPost({ request, env }) {
  if (
    !env?.RESEND_API_KEY ||
    !env?.RESEND_SEGMENT_ID ||
    !env?.SUBSCRIBE_HMAC_SECRET ||
    !env?.TURNSTILE_SECRET
  ) {
    return jsonResponse(
      {
        ok: false,
        error: 'Subscription service is not configured yet. / 订阅服务尚未完成配置。',
      },
      503
    );
  }

  let body;
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
  try {
    if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      body = {
        email: form.get('email'),
        turnstileToken: form.get('turnstileToken') || form.get('cf-turnstile-response'),
        website: form.get('website'),
      };
    } else {
      body = await request.json();
    }
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid request body. / 请求格式无效。' }, 400);
  }

  // Honeypot: pretend success silently without calling external APIs
  const honeypot = typeof body?.website === 'string' ? body.website.trim() : '';
  if (honeypot) {
    return jsonResponse({
      ok: true,
      message: '请查收确认邮件 / Please check your inbox to confirm.',
    });
  }

  const email = normalizeEmail(body?.email);
  if (!email) {
    return jsonResponse(
      { ok: false, error: '请输入有效的邮箱地址。 / Please enter a valid email address.' },
      400
    );
  }

  const turnstileToken = String(body?.turnstileToken || body?.['cf-turnstile-response'] || '').trim();
  if (!turnstileToken) {
    return jsonResponse(
      { ok: false, error: '请先完成人机验证。 / Please complete the verification check.' },
      400
    );
  }

  const verifyForm = new URLSearchParams();
  verifyForm.set('secret', env.TURNSTILE_SECRET);
  verifyForm.set('response', turnstileToken);
  const remoteIp = request.headers.get('CF-Connecting-IP') || '';
  if (remoteIp) verifyForm.set('remoteip', remoteIp);

  let tsData;
  try {
    const tsResp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: verifyForm.toString(),
    });
    tsData = await tsResp.json();
  } catch {
    return jsonResponse(
      { ok: false, error: '人机验证服务暂时不可用，请稍后重试。 / Verification service unavailable.' },
      502
    );
  }

  if (!tsData?.success) {
    return jsonResponse(
      { ok: false, error: '人机验证未通过，请重试。 / Verification failed. Please try again.' },
      400
    );
  }

  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const sig = await signToken(email, exp, env.SUBSCRIBE_HMAC_SECRET);
  const siteUrl = String(env.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const confirmUrl = `${siteUrl}/api/confirm?e=${encodeURIComponent(email)}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
  const safeConfirmUrl = escapeHtml(confirmUrl);

  const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.7;color:#1f2328;max-width:560px;margin:0 auto;padding:24px;">
  <h2 style="margin:0 0 12px 0;font-size:20px;">野文 | Follow the Skyline</h2>
  <p style="margin:0 0 12px 0;">感谢订阅！请点击下方按钮确认你的邮箱地址：</p>
  <p style="margin:0 0 20px 0;color:#57606a;">Thanks for subscribing! Please click the button below to confirm your email address:</p>
  <p style="margin:0 0 24px 0;">
    <a href="${safeConfirmUrl}" style="display:inline-block;background:#1f2328;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:6px;font-weight:600;font-size:15px;">确认订阅 / Confirm Subscription</a>
  </p>
  <p style="margin:0 0 8px 0;font-size:13px;color:#57606a;">如果按钮无法点击，请复制以下链接到浏览器打开（24 小时内有效）：</p>
  <p style="margin:0 0 20px 0;font-size:12px;word-break:break-all;color:#57606a;">${safeConfirmUrl}</p>
  <hr style="border:none;border-top:1px solid #d8dee4;margin:20px 0;">
  <p style="margin:0;font-size:12px;color:#6e7781;">如果这不是你的操作，直接忽略本邮件即可，我们不会再向你发送任何邮件。<br>If you didn't request this, you can safely ignore this email.</p>
</body>
</html>`;

  const text = [
    '野文 | Follow the Skyline',
    '',
    '感谢订阅！请打开以下链接确认你的邮箱地址（24 小时内有效）：',
    'Thanks for subscribing! Please open the link below to confirm your email address (valid for 24 hours):',
    '',
    confirmUrl,
    '',
    '如果这不是你的操作，直接忽略本邮件即可。',
    "If you didn't request this, you can safely ignore this email.",
  ].join('\n');

  let resendResp;
  try {
    resendResp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.SENDER_FROM || DEFAULT_FROM,
        to: [email],
        subject: 'Confirm your subscription · 请确认订阅 野文 | Follow the Skyline',
        html,
        text,
      }),
    });
  } catch {
    return jsonResponse(
      { ok: false, error: '邮件服务暂时不可用，请稍后重试。 / Email service unavailable.' },
      502
    );
  }

  if (!resendResp.ok) {
    return jsonResponse(
      { ok: false, error: '发送确认邮件失败，请稍后重试。 / Could not send confirmation email. Please try again.' },
      502
    );
  }

  return jsonResponse({
    ok: true,
    message: '确认邮件已发送，请查收邮箱（如未收到请检查垃圾箱）。 / Confirmation email sent — please check your inbox.',
  });
}
