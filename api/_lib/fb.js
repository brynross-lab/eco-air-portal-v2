/* Shared server helpers: Firebase Admin, checking who is calling, and member lookups.
 * Files in api/_lib are not routes (Vercel skips names starting with "_").
 *
 * Vercel environment variables:
 *   FIREBASE_SERVICE_ACCOUNT  required. The whole JSON file from Firebase → Project settings → Service accounts.
 *   PLATFORM_ADMINS           required. Comma-separated emails of the people who run the platform
 *                             (can create companies and manage every company's members).
 */
const admin = require('firebase-admin');

let _app = null;
function app() {
  if (_app) return _app;
  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    _app = admin.initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'ecoair-portal' });
    return _app;
  }
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) { const e = new Error('The server key is not set up yet: add FIREBASE_SERVICE_ACCOUNT in Vercel.'); e.status = 500; throw e; }
  let cred;
  try { cred = JSON.parse(raw); } catch (e) { const x = new Error('FIREBASE_SERVICE_ACCOUNT in Vercel is not valid JSON. Paste the whole key file.'); x.status = 500; throw x; }
  _app = admin.initializeApp({ credential: admin.credential.cert(cred) });
  return _app;
}
const db = () => admin.firestore(app());
const auth = () => admin.auth(app());

function platformEmails() {
  return String(process.env.PLATFORM_ADMINS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

// The caller's Firebase ID token, from "Authorization: Bearer <token>".
async function caller(req) {
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) throw httpError(401, 'Sign in first.');
  try { return await auth().verifyIdToken(m[1], true); }
  catch (e) { throw httpError(401, 'Your sign-in has expired. Sign in again.'); }
}

function isPlatform(tok) {
  return !!(tok && (tok.platform === true || (tok.email && tok.email_verified !== false && platformEmails().includes(String(tok.email).toLowerCase()))));
}

const CID = /^[a-z0-9][a-z0-9_-]{1,39}$/;
function checkCid(cid) { if (!CID.test(String(cid || ''))) throw httpError(400, 'That company id is not valid.'); return String(cid); }

async function member(cid, uid) {
  const d = await db().doc(`companies/${cid}/members/${uid}`).get();
  return d.exists ? d.data() : null;
}
async function activeMember(cid, uid) {
  const m = await member(cid, uid);
  return m && m.active !== false ? m : null;
}
async function requireCompanyAdmin(tok, cid) {
  if (isPlatform(tok)) return;
  const m = await activeMember(cid, tok.uid);
  if (!m || !(m.roles || []).includes('admin')) throw httpError(403, 'Only an admin of this company can do that.');
}

function send(res, status, body) { res.status(status).json(body); }
function wrap(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (e) { const s = e.status || 500; if (s >= 500) console.error(e); send(res, s, { ok: false, error: e.message || 'Something went wrong.' }); }
  };
}
function body(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  return b && typeof b === 'object' ? b : {};
}

module.exports = { admin, app, db, auth, platformEmails, isPlatform, caller, httpError, checkCid, member, activeMember, requireCompanyAdmin, send, wrap, body };
