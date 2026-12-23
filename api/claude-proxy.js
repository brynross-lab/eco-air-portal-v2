/* Eco Air Portal v2 - photo reader for the Measure tool ("Read Photo").
 *
 * Used by the builders' AI features: Read Photo (handwritten measure sheet) and the
 * AI Plan Reader (heating drawing -> Master or Work Order). The old Netlify address
 * /.netlify/functions/claude-proxy is pointed here by vercel.json.
 * This function checks the caller is signed in and an active member of their company, then forwards the images
 * and instructions to Claude and returns Claude's reply unchanged.
 *
 * Vercel environment variables:
 *   ANTHROPIC_API_KEY   required. Your Claude API key (console.anthropic.com).
 *   CLAUDE_MODEL        optional. Model used when the tool asks for one that isn't on the allowed list.
 *   FIREBASE_SERVICE_ACCOUNT required. Used to check the caller's sign-in (see api/_lib/fb.js).
 */
const F = require('./_lib/fb');
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-4-6']); // same list as the live portal
const MAX_TOKENS = 32000;   // the Plan Reader writes a full Master
const MAX_PARTS = 40;       // drawing sheets + instructions
const MAX_TEXT = 200000;

function fail(res, status, message) {
  res.status(status).json({ type: 'error', error: { type: 'portal_error', message } });
}

// The caller must be signed in and an active member of the company they say they're working in.
async function isMember(req) {
  const tok = await F.caller(req);
  if (F.isPlatform(tok)) return true;
  const cid = F.checkCid(req.headers['x-ea-company']);
  return !!(await F.activeMember(cid, tok.uid));
}

// Only pass through one user message made of images and text (what the builders send).
function cleanMessages(messages) {
  if (!Array.isArray(messages) || messages.length !== 1) return null;
  const m = messages[0];
  if (!m || m.role !== 'user' || !Array.isArray(m.content) || !m.content.length || m.content.length > MAX_PARTS) return null;
  const content = [];
  for (const part of m.content) {
    if (part && part.type === 'text' && typeof part.text === 'string' && part.text.length < MAX_TEXT) {
      content.push({ type: 'text', text: part.text });
    } else if (part && part.type === 'image' && part.source && part.source.type === 'base64' &&
      /^image\/(jpeg|png|gif|webp)$/.test(part.source.media_type) && typeof part.source.data === 'string') {
      content.push({ type: 'image', source: { type: 'base64', media_type: part.source.media_type, data: part.source.data } });
    } else return null;
  }
  return [{ role: 'user', content }];
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'Use POST.');
  if (!process.env.ANTHROPIC_API_KEY) return fail(res, 500, 'Photo reading is not set up yet: add ANTHROPIC_API_KEY in Vercel.');
  try {
    let ok = false;
    try { ok = await isMember(req); } catch (e) { return fail(res, e.status || 401, e.message || 'Sign in to the staff portal to use photo reading.'); }
    if (!ok) return fail(res, 403, 'Your account is not active in this company.');

    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
    const messages = cleanMessages(body && body.messages);
    if (!messages) return fail(res, 400, 'That request isn\'t something the builders send.');

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': String(process.env.ANTHROPIC_API_KEY).trim(),   // ignore a stray space or line break pasted with the key
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: MODELS.has(body.model) ? body.model : (process.env.CLAUDE_MODEL || DEFAULT_MODEL),
        max_tokens: Math.min(parseInt(body.max_tokens, 10) || 2048, MAX_TOKENS),
        messages
      })
    });
    const text = await r.text();
    res.status(r.status).setHeader('content-type', 'application/json');
    return res.send(text);
  } catch (e) {
    return fail(res, 502, 'Could not reach Claude: ' + (e && e.message || e));
  }
};
