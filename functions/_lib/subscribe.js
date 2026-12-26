const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const encoder = new TextEncoder();

export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return '';
  return email;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

export async function signToken(email, exp, secret) {
  const key = await importHmacKey(secret);
  const payload = encoder.encode(`${email}|${exp}`);
  const mac = await crypto.subtle.sign('HMAC', key, payload);
  return bytesToBase64Url(new Uint8Array(mac));
}

export async function verifyToken(email, exp, sig, secret) {
  if (!email || !sig || !secret) return { ok: false, reason: 'invalid' };
  const expNum = Number.parseInt(String(exp), 10);
  if (!Number.isFinite(expNum) || String(expNum) !== String(exp).trim()) {
    return { ok: false, reason: 'invalid' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec > expNum) {
    return { ok: false, reason: 'expired' };
  }

  const expected = await signToken(email, expNum, secret);
  const a = encoder.encode(expected);
  const b = encoder.encode(String(sig));
  if (a.length !== b.length) {
    return { ok: false, reason: 'invalid' };
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0 ? { ok: true } : { ok: false, reason: 'invalid' };
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function redirectResponse(url, status = 302) {
  return new Response(null, {
    status,
    headers: {
      Location: url,
      'Cache-Control': 'no-store',
    },
  });
}
