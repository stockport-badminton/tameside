// Sending an email, in one place.
//
// Before this, nine emails were built at nine call sites across three files: seven as
// inline HTML string literals, one from a Mailjet-hosted template (TemplateID 6134550,
// i.e. outside version control), and two from SendGrid-exported EJS. Three of those files
// each created their own Mailjet client. Adding an email meant copying whichever block
// looked closest.
//
// Now: `send({ template, data, to, subject, text })`. The template is one of
// views/emails/*.ejs, compiled from emails/*.mjml by `npm run build:email`.
//
// WHAT THIS DELIBERATELY OWNS
//
//   - The From address. It was `results@` in eight places and `website@` in one, for no
//     reason anybody recorded. Both are on the verified domain, so both authenticate;
//     one of them is just harder to recognise in an inbox.
//   - A TextPart on every message. Some senders had none. A message with no plain-text
//     alternative scores worse with spam filters and renders as an empty body in a
//     text-only client.
//   - The `whyReceiving` line the footer prints. It is per-email because the audiences
//     differ — a captain, a club secretary hearing from a stranger, a player on the
//     mailing list — and a transactional email nobody can place is one somebody marks as
//     junk. That is not hypothetical here: a spam complaint in Mailjet suppresses that
//     address permanently and leaves no bounce behind to diagnose.
//
// The Mailjet client is exported as `client` so the controllers can keep re-exporting it
// as `_mailjetClientForTesting`, which is the seam the existing integration tests stub to
// make sure they never send a real email.

const path = require('path');
const ejs = require('ejs');
const mailjet = require('node-mailjet').apiConnect(process.env.MAILJET_KEY, process.env.MAILJET_SECRET);
const log = require('./log');

const TEMPLATE_DIR = path.join(__dirname, '..', 'views', 'emails');

// Every league email comes from here. `results@` rather than `website@`: it is the
// address people already recognise, and it is the one the ReplyTo generally points at.
const FROM = { Email: 'results@tameside-badminton.co.uk', Name: 'Tameside Badminton League' };

// The results mailbox, which is copied on anything a captain does so there is a record.
const RESULTS_MAILBOX = 'tameside.badders.results@gmail.com';

// Turn a block of operator- or public-typed text into the HTML the templates expect.
// Escaped first, then newlines become <br /> — the templates print it with <%- %>, so
// escaping here is what stops a contact-form submission injecting markup into an email
// sent to a club secretary.
function textToHtml(text) {
  return ejs.escapeXML(String(text == null ? '' : text)).replace(/\r?\n/g, '<br />');
}

function renderTemplate(name, data) {
  return new Promise((resolve, reject) => {
    ejs.renderFile(path.join(TEMPLATE_DIR, name + '.ejs'), data || {},
      (err, html) => (err ? reject(err) : resolve(html)));
  });
}

// OUTSIDE PRODUCTION, MAIL GOES ONLY TO THE RESULTS MAILBOX (BL-06 task 3). Locally every
// address in the scrubbed database is a plus-alias of it (tameside.badders.results+…@), so
// local mail lands in one inbox and says who it was for. What that can't cover is an address
// that never came from the database: one typed into a form, or a plain `npm run dev`
// against production, where every address is real. So any other recipient is refused here,
// the one place every send passes through, and the error names it.
//
// On unless NODE_ENV is 'production' (the Dockerfile sets it) or 'test' (the suite stubs
// the client and asserts on made-up addresses). Unset counts as local, deliberately.
const LOCAL_RECIPIENT = /^tameside\.badders\.results(\+[^@\s]*)?@gmail\.com$/i;
const mailIsLocal = () => process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test';

function assertLocalRecipients(what, lists) {
  if (!mailIsLocal()) return;
  const refused = lists.flat().map(r => r.Email).filter(e => !LOCAL_RECIPIENT.test(String(e || '').trim()));
  if (refused.length) {
    throw new Error(`${what} refused outside production: ${refused.join(', ')} is not the results ` +
      'mailbox or a tameside.badders.results+…@gmail.com alias (utils/mailer.js)');
  }
}

const asRecipients = (value) => (Array.isArray(value) ? value : [value])
  .filter(Boolean)
  .map(v => (typeof v === 'string' ? { Email: v } : v));

// Mailjet's own cap is 15MB for the whole base64-encoded request. Ten is the point at
// which a message starts being rejected by receiving servers rather than by Mailjet.
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

// Turn { filename, contentType, content } into Mailjet's Attachment shape. Content may
// be a Buffer or an already-base64 string; a Buffer is the normal case and encoding it
// here means no call site has to know the wire format.
function asAttachments(list) {
  return (Array.isArray(list) ? list : [list]).filter(Boolean).map(file => {
    if (!file.filename) throw new Error('an attachment needs a filename');
    if (!file.contentType) throw new Error(`attachment ${file.filename} needs a contentType`);
    const content = Buffer.isBuffer(file.content)
      ? file.content.toString('base64')
      : String(file.content || '');
    if (!content) throw new Error(`attachment ${file.filename} is empty`);
    return { ContentType: file.contentType, Filename: file.filename, Base64Content: content };
  });
}

/**
 * Render a template and send it.
 *
 * @param {string} template  name of a views/emails/*.ejs (no extension)
 * @param {object} data      template variables; `whyReceiving` reaches the footer
 * @param {string} subject
 * @param {string} text      the plain-text alternative — required, see above
 * @param {string|object|Array} to
 * @param {string|object|Array} [bcc]   omit for no Bcc; pass `true` for the results mailbox
 * @param {string|object} [replyTo]
 * @param {string} [customId]           shows up in Mailjet's message log
 * @param {string} [eventPayload]       comes back as `Payload` on Mailjet's event callbacks
 * @param {Array} [attachments]         [{ filename, contentType, content: Buffer }]
 */
async function send({ template, data, subject, text, to, bcc, replyTo, customId, eventPayload, attachments }) {
  if (!template) throw new Error('send() needs a template');
  if (!subject) throw new Error(`send(${template}) needs a subject`);
  if (!text) throw new Error(`send(${template}) needs a plain-text alternative`);
  const recipients = asRecipients(to);
  if (!recipients.length) throw new Error(`send(${template}) has no recipients`);

  const bccList = bcc === true ? asRecipients(RESULTS_MAILBOX) : asRecipients(bcc);
  assertLocalRecipients(`send(${template})`, [recipients, bccList]);

  const html = await renderTemplate(template, data);

  const message = {
    From: FROM,
    To: recipients,
    Subject: subject,
    TextPart: text,
    HTMLPart: html,
  };
  if (replyTo) message.ReplyTo = asRecipients(replyTo)[0];
  if (bccList.length) message.Bcc = bccList;
  if (customId) message.CustomID = customId;
  if (eventPayload) message.EventPayload = String(eventPayload);

  // Mailjet v3.1 takes attachments base64-encoded inline, so the whole message including
  // the file has to fit its 15MB request limit. The registration form is ~8KB; anything
  // approaching the limit belongs behind a link instead, so an oversized one is refused
  // here rather than becoming an opaque API error at send time.
  const files = asAttachments(attachments);
  if (files.length) {
    const total = files.reduce((n, f) => n + f.Base64Content.length, 0);
    if (total > MAX_ATTACHMENT_BYTES) {
      throw new Error(`send(${template}) attachments total ${total} bytes, over the ${MAX_ATTACHMENT_BYTES} limit`);
    }
    message.Attachments = files;
  }

  // Timed because several requests wait on this before answering — publishing a result
  // among them (Stockport's HARD-47). Grep Cloud Logging for `[timing]`.
  const started = Date.now();
  let outcome = 'ok';
  try {
    return await mailjet.post('send', { version: 'v3.1' }).request({ Messages: [message] });
  } catch (err) {
    outcome = 'failed';
    throw err;
  } finally {
    const ms = Date.now() - started;
    log.info({ timing: { stage: 'mail', step: template, ms, outcome } }, `[timing] mail: ${template} ${ms}ms ${outcome}`);
  }
}

// Mailjet takes 50 recipients a message, To, Cc and Bcc together, and 50 messages a call.
const RECIPIENTS_PER_MESSAGE = 50;

// Crude, but only ever a fallback: for a forwarded message that arrived with html and no
// plain-text part, so the forward still has one.
function htmlToText(html) {
  return String(html || '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Pass someone else's message on, unchanged, to a list. For the inbound list forwarder
 * (controllers/inboundEmailController.js), which is the one sender that has no template:
 * the body is the original author's.
 *
 * The From stays OURS, with the author's name on it. Sending as `someone@gmail.com` from our
 * Mailjet account would fail their domain's DMARC, and a domain on p=reject would have the
 * forward binned. That is why mailing lists say "Name via List" and put the author in
 * Reply-To. The "every email needs a text part" rule still holds: one is made from the html
 * when the original had none.
 *
 * `bcc` is chunked into as many messages as Mailjet's per-message limit needs, all in one
 * API call. Returns the number of messages sent.
 */
async function forward({ fromName, subject, html, text, to, bcc, replyTo, headers, attachments, customId }) {
  if (!subject) throw new Error('forward() needs a subject');
  const plain = text && String(text).trim() ? String(text) : htmlToText(html);
  if (!plain) throw new Error('forward() has neither text nor html to send');
  const toList = asRecipients(to);
  if (!toList.length) throw new Error('forward() has no To');
  const bccList = asRecipients(bcc);
  assertLocalRecipients('forward()', [toList, bccList]);

  const files = (attachments || []).filter(f => !f.contentId);
  const inline = (attachments || []).filter(f => f.contentId);
  const total = [...files, ...inline].reduce((n, f) => n + Math.ceil(f.content.length * 4 / 3), 0);
  if (total > MAX_ATTACHMENT_BYTES) {
    throw new Error(`forward() attachments total ${total} bytes, over the ${MAX_ATTACHMENT_BYTES} limit`);
  }

  const base = {
    From: { Email: FROM.Email, Name: fromName ? `${fromName} via Tameside Badminton` : FROM.Name },
    To: toList,
    Subject: subject,
    TextPart: plain,
    HTMLPart: html || textToHtml(plain),
  };
  if (replyTo) base.ReplyTo = asRecipients(replyTo)[0];
  if (headers && Object.keys(headers).length) base.Headers = headers;
  if (customId) base.CustomID = customId;
  if (files.length) base.Attachments = asAttachments(files);
  if (inline.length) {
    base.InlinedAttachments = inline.map(f => ({ ...asAttachments([f])[0], ContentID: f.contentId }));
  }

  const perMessage = RECIPIENTS_PER_MESSAGE - toList.length;
  const messages = [];
  if (!bccList.length) messages.push(base);
  for (let i = 0; i < bccList.length; i += perMessage) {
    messages.push({ ...base, Bcc: bccList.slice(i, i + perMessage) });
  }

  const started = Date.now();
  let outcome = 'ok';
  try {
    await mailjet.post('send', { version: 'v3.1' }).request({ Messages: messages });
    return messages.length;
  } catch (err) {
    outcome = 'failed';
    throw err;
  } finally {
    const ms = Date.now() - started;
    log.info({ timing: { stage: 'mail', step: `forward x${messages.length}`, ms, outcome } }, `[timing] mail: forward x${messages.length} ${ms}ms ${outcome}`);
  }
}

module.exports = {
  send,
  forward,
  htmlToText,
  RECIPIENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  renderTemplate,
  textToHtml,
  client: mailjet,
  FROM,
  RESULTS_MAILBOX,
  LOCAL_RECIPIENT,
};
