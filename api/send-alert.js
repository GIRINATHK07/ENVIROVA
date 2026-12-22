// Vercel Serverless Function: /api/send-alert
// Supports automatic SMS dispatch via Twilio OR generic webhook relay.
// Configure environment variables in Vercel Project Settings:
// - TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER
// - OR ALERT_WEBHOOK_URL (e.g. Fast2SMS / MSG91 / Make / Slack / Discord webhook)

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { phones = [], message = '', meta = {} } = body;
    const cleanPhones = (Array.isArray(phones) ? phones : [phones])
      .map((p) => String(p || '').trim())
      .filter((p) => p.length >= 8 && !p.endsWith('0000000000'));

    if (!message) {
      return res.status(400).json({ ok: false, error: 'Alert message is required' });
    }

    const twilioSid = process.env.TWILIO_ACCOUNT_SID;
    const twilioToken = process.env.TWILIO_AUTH_TOKEN;
    const twilioFrom = process.env.TWILIO_FROM_NUMBER;
    const webhookUrl = process.env.ALERT_WEBHOOK_URL;

    // 1. Twilio SMS path
    if (twilioSid && twilioToken && twilioFrom && cleanPhones.length > 0) {
      const auth = Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
      const results = [];
      for (const to of cleanPhones) {
        const params = new URLSearchParams({ From: twilioFrom, To: to, Body: message });
        const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: params.toString()
        });
        const data = await resp.json().catch(() => ({}));
        results.push({ to, ok: resp.ok, sid: data.sid || null, error: data.message || null });
      }
      const anyOk = results.some((r) => r.ok);
      return res.status(anyOk ? 200 : 502).json({
        ok: anyOk,
        provider: 'twilio',
        delivery_status: anyOk ? 'sent_sms_webhook' : 'logged',
        results
      });
    }

    // 2. Generic Webhook relay path (MSG91 / Fast2SMS / Zapier / Discord / Slack)
    if (webhookUrl) {
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app: 'ENVIROVA', phones: cleanPhones, message, meta, timestamp: new Date().toISOString() })
      });
      return res.status(resp.ok ? 200 : 502).json({
        ok: resp.ok,
        provider: 'webhook',
        delivery_status: resp.ok ? 'sent_sms_webhook' : 'logged'
      });
    }

    // 3. No server SMS provider configured yet — return sms_intent_ready so client offers one-tap SMS / logs to Supabase
    return res.status(200).json({
      ok: true,
      provider: 'none_configured',
      delivery_status: 'sms_intent_ready',
      recipients: cleanPhones.length,
      note: 'Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER (or ALERT_WEBHOOK_URL) in Vercel Env Vars for silent server-side SMS dispatch.'
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || 'Alert dispatch error' });
  }
}
