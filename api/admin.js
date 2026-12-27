/* Accounts and companies. Everything here runs with the server key, so every action checks
 * who is calling first. The database rules never let the app write member records itself.
 *
 * POST /api/admin  { action, ... }   with "Authorization: Bearer <Firebase ID token>"
 *   ensure         { email }                                    no sign-in needed; see below
 *   createCompany  { cid, name, color?, adminUsername? }        platform admins only
 *   invite         { cid, email, name, roles, type, username? } company admins
 *   update         { cid, uid, roles?, type?, name?, active?, signOut? }  company admins
 *   nextNumber     { cid, kind: 'invoice' | 'job' }             any active member
 *
 * "ensure" lets a platform admin (an email in PLATFORM_ADMINS) get an account the first time:
 * it creates the account with no password, then the sign-in page sends the set-password email.
 * For any other email it does nothing, and it answers the same either way.
 */
const F = require('./_lib/fb');

const ROLES = ['installer', 'foreman', 'ap', 'admin'];
const TYPES = ['employee', 'sub'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;

function cleanEmail(e) { const s = String(e || '').trim().toLowerCase(); if (!EMAIL.test(s) || s.length > 200) throw F.httpError(400, 'Enter a valid email address.'); return s; }
function cleanName(n) { const s = String(n || '').replace(/\s+/g, ' ').trim(); if (!s || s.length > 80) throw F.httpError(400, 'Enter their name.'); return s; }
function cleanRoles(r) {
  const list = Array.isArray(r) ? r.map(x => String(x).toLowerCase()) : [];
  const out = ROLES.filter(x => list.includes(x));
  if (!out.length) throw F.httpError(400, 'Pick at least one role.');
  return out;
}
function cleanType(t) { const s = String(t || '').toLowerCase(); if (!TYPES.includes(s)) throw F.httpError(400, 'Pick employee or sub.'); return s; }

async function userFor(email, name) {
  try { return await F.auth().getUserByEmail(email); }
  catch (e) {
    if (e.code !== 'auth/user-not-found') throw e;
    return F.auth().createUser({ email, displayName: name || undefined });
  }
}

async function usernameTaken(cid, username, uid) {
  const q = await F.db().collection(`companies/${cid}/members`).where('username', '==', username).get();
  return q.docs.some(d => d.id !== uid);
}
async function pickUsername(cid, name, uid) {
  const parts = name.toLowerCase().normalize('NFD').replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean);
  const base = ((parts[0] || 'user') + (parts[1] ? parts[1][0] : '')).slice(0, 30);
  for (let i = 0; i < 50; i++) {
    const u = i ? base + (i + 1) : base;
    const staff = await F.db().doc(`companies/${cid}/staff/${u}`).get();
    const ownStaff = staff.exists && staff.data()._uid === uid;
    if ((!staff.exists || ownStaff) && !(await usernameTaken(cid, u, uid))) return u;
  }
  throw F.httpError(409, 'Could not pick a username. Enter one.');
}

// Mirror a member into the company's staff list, which the app uses for names and assignments.
function staffRecord(m) {
  return {
    name: m.name, username: m.username, email: m.email, _uid: m.uid,
    role: m.roles.includes('admin') ? 'admin' : 'staff', roles: m.roles, type: m.type,
    _deleted: m.active === false,
    passwordHash: F.admin.firestore.FieldValue.delete()
  };
}

async function ensure(b) {
  let email; try { email = cleanEmail(b.email); } catch (e) { return { ok: true }; }
  if (!F.platformEmails().includes(email)) return { ok: true };
  const u = await userFor(email);
  if (!(u.customClaims && u.customClaims.platform)) await F.auth().setCustomUserClaims(u.uid, Object.assign({}, u.customClaims, { platform: true }));
  await F.db().doc(`users/${u.uid}`).set({ email, platform: true }, { merge: true });
  return { ok: true };
}

async function createCompany(tok, b) {
  if (!F.isPlatform(tok)) throw F.httpError(403, 'Only a platform admin can add a company.');
  const cid = F.checkCid(b.cid);
  const name = cleanName(b.name);
  const ref = F.db().doc(`companies/${cid}`);
  if ((await ref.get()).exists) throw F.httpError(409, 'A company with that id already exists.');
  const color = /^#[0-9a-f]{6}$/i.test(String(b.color || '')) ? String(b.color) : null;
  await ref.set({ name, color, createdAt: F.admin.firestore.FieldValue.serverTimestamp(), createdBy: tok.uid });
  // The platform admin who adds it becomes its first admin.
  const me = await F.auth().getUser(tok.uid);
  const res = await invite(tok, { cid, email: me.email, name: b.adminName || me.displayName || me.email.split('@')[0], roles: ['admin'], type: b.adminType || 'employee', username: b.adminUsername });
  return { ok: true, cid, admin: res };
}

// Someone could sign up with a staff member's email before they're invited, then inherit the
// invite. If the account isn't in any company yet, reset its password and sign it out everywhere,
// so only the person who receives the set-password email can get in.
async function lockOutPreRegistered(u) {
  if (u.customClaims && u.customClaims.platform) return;
  const prof = await F.db().doc(`users/${u.uid}`).get();
  const inAny = prof.exists && (prof.data().companies || []).length > 0;
  if (inAny) return;
  const hasPassword = (u.providerData || []).some(p => p.providerId === 'password') || !!u.passwordHash;
  if (!hasPassword) return;
  await F.auth().updateUser(u.uid, { password: require('crypto').randomBytes(24).toString('base64url') });
  await F.auth().revokeRefreshTokens(u.uid).catch(() => {});
}

async function invite(tok, b) {
  const cid = F.checkCid(b.cid);
  await F.requireCompanyAdmin(tok, cid);
  const co = await F.db().doc(`companies/${cid}`).get();
  if (!co.exists) throw F.httpError(404, 'That company does not exist.');
  const email = cleanEmail(b.email), name = cleanName(b.name), roles = cleanRoles(b.roles), type = cleanType(b.type);
  const u = await userFor(email, name);
  const existing = await F.member(cid, u.uid);
  await lockOutPreRegistered(u);
  let username = existing && existing.username;
  if (b.username) {
    const want = String(b.username).trim().toLowerCase();
    if (!USERNAME.test(want)) throw F.httpError(400, 'That username is not valid.');
    if (await usernameTaken(cid, want, u.uid)) throw F.httpError(409, `Someone else is already linked to @${want}.`);
    username = want;
  }
  if (!username) username = await pickUsername(cid, name, u.uid);
  const m = {
    uid: u.uid, email, name, username, roles, type, active: true,
    invitedBy: tok.uid, invitedAt: existing && existing.invitedAt || new Date().toISOString(), updatedAt: new Date().toISOString()
  };
  const batch = F.db().batch();
  batch.set(F.db().doc(`companies/${cid}/members/${u.uid}`), m);
  batch.set(F.db().doc(`companies/${cid}/staff/${username}`), staffRecord(m), { merge: true });
  batch.set(F.db().doc(`users/${u.uid}`), { email, name, companies: F.admin.firestore.FieldValue.arrayUnion(cid) }, { merge: true });
  await batch.commit();
  return { ok: true, uid: u.uid, username, email, isNew: !existing };
}

async function update(tok, b) {
  const cid = F.checkCid(b.cid);
  await F.requireCompanyAdmin(tok, cid);
  const uid = String(b.uid || '');
  const m = await F.member(cid, uid);
  if (!m) throw F.httpError(404, 'That person is not in this company.');
  if (!F.isPlatform(tok)) {
    const target = await F.auth().getUser(uid).catch(() => null);
    if (target && target.customClaims && target.customClaims.platform)
      throw F.httpError(403, 'Only a platform admin can change a platform admin\'s access.');
  }
  const next = Object.assign({}, m);
  if (b.roles !== undefined) next.roles = cleanRoles(b.roles);
  if (b.type !== undefined) next.type = cleanType(b.type);
  if (b.name !== undefined) next.name = cleanName(b.name);
  if (b.active !== undefined) next.active = !!b.active;
  if (uid === tok.uid && (next.active === false || !next.roles.includes('admin')) && !F.isPlatform(tok))
    throw F.httpError(400, 'You can\'t remove your own admin access. Ask another admin.');
  next.updatedAt = new Date().toISOString();
  const batch = F.db().batch();
  batch.set(F.db().doc(`companies/${cid}/members/${uid}`), next);
  batch.set(F.db().doc(`companies/${cid}/staff/${next.username}`), staffRecord(next), { merge: true });
  await batch.commit();
  if (next.active === false || b.signOut) await F.auth().revokeRefreshTokens(uid).catch(() => {});
  return { ok: true };
}

// Invoice and job numbers are handed out here, one at a time, so nobody can reset or reuse them.
async function nextNumber(tok, b) {
  const cid = F.checkCid(b.cid);
  const m = await F.activeMember(cid, tok.uid);
  if (!m && !F.isPlatform(tok)) throw F.httpError(403, 'Your account is not active in this company.');
  const ref = F.db().doc(`companies/${cid}/meta/counters`);
  if (b.kind === 'invoice') {
    const who = String((m && m.username) || 'x').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'X';
    const field = 'inv_' + who;
    const n = await F.db().runTransaction(async tx => {
      const d = await tx.get(ref); const cur = (d.exists && d.data()[field]) || 0;
      tx.set(ref, { [field]: cur + 1 }, { merge: true }); return cur + 1;
    });
    return { ok: true, number: 'INV-' + who + '-' + String(n).padStart(4, '0') };
  }
  if (b.kind === 'job') {
    const n = await F.db().runTransaction(async tx => {
      const d = await tx.get(ref); const cur = (d.exists && d.data().jobCounter) || 1000;
      tx.set(ref, { jobCounter: cur + 1 }, { merge: true }); return cur + 1;
    });
    const prefix = cid === 'ecoair' ? 'ECO' : cid.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    return { ok: true, number: prefix + '-' + n };
  }
  throw F.httpError(400, 'Unknown number kind.');
}

module.exports = F.wrap(async (req, res) => {
  if (req.method !== 'POST') return F.send(res, 405, { ok: false, error: 'Use POST.' });
  const b = F.body(req);
  if (b.action === 'ensure') return F.send(res, 200, await ensure(b));
  const tok = await F.caller(req);
  if (b.action === 'createCompany') return F.send(res, 200, await createCompany(tok, b));
  if (b.action === 'invite') return F.send(res, 200, await invite(tok, b));
  if (b.action === 'update') return F.send(res, 200, await update(tok, b));
  if (b.action === 'nextNumber') return F.send(res, 200, await nextNumber(tok, b));
  F.send(res, 400, { ok: false, error: 'Unknown action.' });
});
