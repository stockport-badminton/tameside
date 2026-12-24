// POST /webhooks/mailjet — Mailjet's event callbacks.
//
// WHY THIS EXISTS. A captain's address stopped receiving league email and there was
// nothing to look at. Mailjet's REST API is no help after the fact: the message-level log
// only goes back a few weeks, its `Status` filter is silently ignored (asking for
// `?Status=blocked` returns recently *delivered* messages), and `DeliveredCount` on a
// contact reads 0 for everybody including addresses you can watch receive mail. The only
// reliable signal was a per-contact lookup showing `IsSpamComplaining: true` — which says
// what happened but not what the receiving server said, and only if you already suspect
// the address.
//
// So: capture the events as they happen. A `blocked` or `bounce` event carries the
// receiving server's own text in `error_related_to` / `error` / `comment`, which is the
// difference between "Outlook is blocking us" and a diagnosis.
//
// WHAT MATTERS MOST HERE IS `spam`. A single junk click permanently suppresses that
// address in Mailjet — no bounce, no rejection, nothing in the logs, mail simply stops.
// This is the only way to find out on the day rather than months later.
//
// AUTHENTICATION. Mailjet does not sign event callbacks, so the URL carries a shared
// secret: configure it as `https://tameside-badminton.co.uk/webhooks/mailjet?t=<token>`
// and set MAILJET_WEBHOOK_TOKEN to the same value. Without the token the route 404s
// rather than 401s, so a scanner learns nothing about what lives here.
//
// It answers 200 on a payload it accepted. Mailjet retries a non-2xx, and there is
// nothing to gain from making it retry a message we have already written down — except
// when recording a bounced login-cull warning fails, which answers 500 so it is retried.
//
// A LOGIN CULL WARNING THAT DID NOT ARRIVE is recorded against its account (the account id
// goes out as EventPayload and comes back as `Payload`), so the cull lists it as "warning
// bounced" rather than, a month later, as "no answer". See docs/login-cull.md.

const AuthCull = require('../models/authCull');
const log = require('../utils/log');

const EVENTS_OF_CONCERN = new Set(['bounce', 'blocked', 'spam', 'unsub']);
const UNDELIVERED = new Set(['bounce', 'blocked']);

// Mailjet posts either one event object or an array of them, depending on whether
// grouping is enabled on the callback.
function asEvents(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') return [body];
  return [];
}

// The receiving server's own words, wherever Mailjet put them this time. The field names
// differ by event type and have changed over the years, so this reads all of them rather
// than betting on one.
function reasonFrom(event) {
  const parts = [
    event.error_related_to && `related_to=${event.error_related_to}`,
    event.error && `error=${event.error}`,
    event.error_code && `code=${event.error_code}`,
    event.comment && `comment=${event.comment}`,
    event.blocked_reason && `blocked=${event.blocked_reason}`,
    event.hard_bounce === true && 'hard_bounce',
    event.hard_bounce === false && 'soft_bounce',
    event.source && `source=${event.source}`,
  ].filter(Boolean);
  return parts.length ? parts.join(' ') : 'no reason given';
}

// Mailjet's `time` is unix seconds; anything else means now.
function eventTime(event) {
  const t = Number(event.time);
  return Number.isFinite(t) && t > 0 ? new Date(t * 1000) : new Date();
}

async function recordCullBounce(event, type, customId) {
  if (customId !== 'LoginInactive' || !UNDELIVERED.has(type)) return;
  const userId = String(event.Payload || event.payload || '').trim();
  if (!userId) {
    // Sent before the payload existed. Mark it by hand: AuthCull.recordBounce(userId, …).
    log.error({ event: type }, `[login-cull] ${type} for ${event.email} carries no account id; not recorded`);
    return;
  }
  const marked = await AuthCull.recordBounce(userId, reasonFrom(event), eventTime(event));
  log.info({ event: type, userId, marked }, `[login-cull] warning ${type} for ${userId}: ${marked ? 'listed for review' : 'no warning on record'}`);
}

exports.receive = async function (req, res) {
  const expected = process.env.MAILJET_WEBHOOK_TOKEN;
  // No token configured means the endpoint is not in use; behave as if it does not exist.
  if (!expected) return res.status(404).end();
  if (req.query.t !== expected) return res.status(404).end();

  const events = asEvents(req.body);
  if (!events.length) return res.status(400).json({ error: 'expected an event payload' });

  for (const event of events) {
    const type = String(event.event || 'unknown');
    const email = String(event.email || 'unknown');
    const customId = event.CustomID || event.custom_id || '';
    const line = `[mailjet] ${type} ${email}`
      + (customId ? ` (${customId})` : '')
      + ` :: ${reasonFrom(event)}`;

    // log.error for the events that mean somebody has stopped receiving mail, so they
    // stand out in the Cloud Run logs; log.info for the routine ones (open, click,
    // sent) in case grouping is ever turned on for those too.
    if (EVENTS_OF_CONCERN.has(type)) log.error({ event: type, customId }, line);
    else log.info({ event: type, customId }, line);
  }

  try {
    for (const event of events) {
      await recordCullBounce(event, String(event.event || 'unknown'), event.CustomID || event.custom_id || '');
    }
  } catch (err) {
    log.error({ err }, '[login-cull] recording a bounce failed');
    return res.status(500).json({ error: 'not recorded' });
  }

  res.json({ ok: true, received: events.length });
};

exports._reasonFromForTesting = reasonFrom;
exports._asEventsForTesting = asEvents;
