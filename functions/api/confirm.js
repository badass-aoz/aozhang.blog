import {
  normalizeEmail,
  redirectResponse,
  verifyToken,
} from '../_lib/subscribe.js';

const DEFAULT_SITE_URL = 'https://aozhang.blog';

export async function onRequestGet({ request, env }) {
  const siteUrl = String(env?.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const statusRedirect = (status) => redirectResponse(`${siteUrl}/subscribe/?status=${status}`, 302);

  if (!env?.RESEND_API_KEY || !env?.RESEND_SEGMENT_ID || !env?.SUBSCRIBE_HMAC_SECRET) {
    return statusRedirect('error');
  }

  const url = new URL(request.url);
  const email = normalizeEmail(url.searchParams.get('e') || '');
  const exp = url.searchParams.get('exp') || '';
  const sig = url.searchParams.get('sig') || '';

  const check = await verifyToken(email, exp, sig, env.SUBSCRIBE_HMAC_SECRET);
  if (!check.ok) {
    return statusRedirect(check.reason === 'expired' ? 'expired' : 'invalid');
  }

  const authHeaders = {
    Authorization: `Bearer ${env.RESEND_API_KEY}`,
    'Content-Type': 'application/json',
  };
  const encodedEmail = encodeURIComponent(email);
  const encodedSegment = encodeURIComponent(env.RESEND_SEGMENT_ID);

  try {
    // 1. Create contact attached to the subscriber segment
    const createResp = await fetch('https://api.resend.com/contacts', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        email,
        unsubscribed: false,
        segments: [{ id: env.RESEND_SEGMENT_ID }],
      }),
    });

    if (!createResp.ok && createResp.status !== 409) {
      return statusRedirect('error');
    }

    // 2. Ensure previously-unsubscribed contacts are cleanly re-subscribed
    const patchResp = await fetch(`https://api.resend.com/contacts/${encodedEmail}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ unsubscribed: false }),
    });
    if (!patchResp.ok) {
      return statusRedirect('error');
    }

    // 3. If contact already existed (409), guarantee membership in the target segment
    if (createResp.status === 409) {
      const segResp = await fetch(
        `https://api.resend.com/contacts/${encodedEmail}/segments/${encodedSegment}`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` },
        }
      );
      if (!segResp.ok && segResp.status !== 409) {
        return statusRedirect('error');
      }
    }

    return statusRedirect('confirmed');
  } catch {
    return statusRedirect('error');
  }
}
