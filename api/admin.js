/* Accounts and companies. Everything here runs with the server key, so every action checks
 * who is calling first. The database rules never let the app write member records itself.
 *
 * POST /api/admin  { action, ... }   with "Authorization: Bearer <Firebase ID token>"
 *   ensure         { email }                                    no sign-in needed; see below
 *   createCompany  { cid, name, color?, adminUsername? }        platform admins only
 *   invite         { cid, email, name, roles, type, username? } company admins
 *   update         { cid, uid, roles?, type?, name?, active?, signOut? }  company admins
 *   nextNumber     { cid, kind: 'invoice' | 'job' }             any active member
 *   claimInvite    { code, name, email?, password? }            no sign-in needed for a new account
 *   unionMembers   { union }                                    platform admins only
 *   rules          { op: 'status' | 'publish' | 'undo' }        platform admins only
 *
 * Free member workspaces ("solo"): a union member opens an invite link (invites/{code}) and gets
 * their own one-person workspace, companies/{s-…} with kind "solo", inside that union. The union's
 * shared directory (builders, sites, site addresses, price book) lives under unions/{union}.
 *
 * "ensure" lets a platform admin (an email in PLATFORM_ADMINS) get an account the first time:
 * it creates the account with no password, then the sign-in page sends the set-password email.
 * For any other email it does nothing, and it answers the same either way.
 */
const F = require('./_lib/fb');
const fs = require('fs');
const path = require('path');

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
  if (co.data().kind === 'solo' && !F.isPlatform(tok)) throw F.httpError(403, 'A free member workspace is for one person only.');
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

/* ───────────── free member workspaces ───────────── */
const SOLO_FEATURES = { workorders: true, invoices: true, logbook: true, flags: true, measure: false, siteplans: true, ai: false };
const CODE = /^[A-Za-z0-9_-]{16,64}$/;

async function optionalCaller(req) {
  if (!/^Bearer\s+\S{20,}/i.test(String(req.headers.authorization || ''))) return null;
  return F.caller(req);
}

// Use up one place on the invite, or say why it can't be used.
async function takeInvite(code) {
  const ref = F.db().doc(`invites/${code}`);
  return F.db().runTransaction(async tx => {
    const d = await tx.get(ref);
    if (!d.exists) throw F.httpError(404, 'That invite link is not valid. Ask for a new one.');
    const inv = d.data();
    if (inv.active === false) throw F.httpError(410, 'That invite link has been switched off. Ask for a new one.');
    if (inv.expiresAt && new Date(inv.expiresAt).getTime() < Date.now()) throw F.httpError(410, 'That invite link has expired. Ask for a new one.');
    const max = parseInt(inv.maxUses, 10) || 1, used = parseInt(inv.uses, 10) || 0;
    if (used >= max) throw F.httpError(410, 'That invite link has already been used. Ask for a new one.');
    tx.update(ref, { uses: used + 1, lastUsedAt: new Date().toISOString() });
    return inv;
  });
}
async function giveBackInvite(code) {
  await F.db().doc(`invites/${code}`).update({ uses: F.admin.firestore.FieldValue.increment(-1) }).catch(() => {});
}

async function claimInvite(req, b) {
  const code = String(b.code || '');
  if (!CODE.test(code)) throw F.httpError(400, 'That invite link is not valid.');
  const name = cleanName(b.name);
  if (b.agreed !== true) throw F.httpError(400, 'Agree to the terms of use and privacy policy first.');
  const tok = await optionalCaller(req);
  let email = null, password = null;
  if (!tok) {
    email = cleanEmail(b.email);
    password = String(b.password || '');
    if (password.length < 8 || password.length > 128) throw F.httpError(400, 'Pick a password of at least 8 characters.');
    // An email that already has an account must sign in first, so nobody can claim someone else's account.
    const there = await F.auth().getUserByEmail(email).catch(e => { if (e.code === 'auth/user-not-found') return null; throw e; });
    if (there) throw F.httpError(409, 'There is already an account for that email. Sign in first, then open the invite link again.');
  }
  // Already in this union with a workspace? Just send them there.
  const peek = await F.db().doc(`invites/${code}`).get();
  if (!peek.exists) throw F.httpError(404, 'That invite link is not valid. Ask for a new one.');
  const union = String(peek.data().union || '');
  if (!F.checkCid(union)) throw F.httpError(500, 'That invite has no union.');
  if (tok) {
    const had = await F.db().doc(`unions/${union}/members/${tok.uid}`).get();
    if (had.exists && had.data().cid) return { ok: true, cid: had.data().cid, existing: true };
  }
  const inv = await takeInvite(code);
  let u;
  try {
    u = tok ? await F.auth().getUser(tok.uid) : await F.auth().createUser({ email, password, displayName: name });
  } catch (e) {
    await giveBackInvite(code);
    if (e.code === 'auth/email-already-exists') throw F.httpError(409, 'There is already an account for that email. Sign in first, then open the invite link again.');
    if (e.code === 'auth/invalid-password') throw F.httpError(400, 'Pick a password of at least 8 characters.');
    throw e;
  }
  email = u.email;
  const cid = 's-' + require('crypto').randomBytes(6).toString('hex');
  const username = await pickUsername(cid, name, u.uid);
  const now = new Date().toISOString();
  const m = { uid: u.uid, email, name, username, roles: ['admin', 'installer'], type: 'employee', active: true, invitedBy: inv.createdBy || '', invitedAt: now, updatedAt: now };
  const batch = F.db().batch();
  batch.set(F.db().doc(`companies/${cid}`), {
    name, kind: 'solo', plan: 'free', union, owner: u.uid, features: Object.assign({}, SOLO_FEATURES),
    createdAt: F.admin.firestore.FieldValue.serverTimestamp(), invite: code
  });
  batch.set(F.db().doc(`companies/${cid}/members/${u.uid}`), m);
  batch.set(F.db().doc(`companies/${cid}/staff/${username}`), staffRecord(m), { merge: true });
  batch.set(F.db().doc(`users/${u.uid}`), { email, name, companies: F.admin.firestore.FieldValue.arrayUnion(cid), unions: F.admin.firestore.FieldValue.arrayUnion(union) }, { merge: true });
  batch.set(F.db().doc(`unions/${union}/members/${u.uid}`), { uid: u.uid, name, email, cid, active: true, joinedAt: now, agreedAt: now, invite: code, inviteNote: inv.note || '' });
  await batch.commit();
  return { ok: true, cid, email, isNew: !tok };
}

// The union's member list, with when each person last used the app.
async function unionMembers(tok, b) {
  if (!F.isPlatform(tok)) throw F.httpError(403, 'Only a platform admin can see this.');
  const union = F.checkCid(b.union);
  const snap = await F.db().collection(`unions/${union}/members`).get();
  const rows = snap.docs.map(d => d.data());
  const seen = {};
  for (let i = 0; i < rows.length; i += 100) {
    const r = await F.auth().getUsers(rows.slice(i, i + 100).map(x => ({ uid: x.uid })));
    r.users.forEach(x => { seen[x.uid] = x.metadata.lastRefreshTime || x.metadata.lastSignInTime || null; });
  }
  return { ok: true, members: rows.map(x => ({ uid: x.uid, name: x.name, email: x.email, cid: x.cid, active: x.active !== false, joinedAt: x.joinedAt, lastSeen: seen[x.uid] ? new Date(seen[x.uid]).toISOString() : null })) };
}

// The database and file rules that ship with this version of the app (firestore.rules, storage.rules).
// "publish" puts exactly those files live, so a platform admin can do it from a phone instead of
// pasting into the Firebase console. Google checks the rules before releasing them: a file with a
// mistake is refused and the live rules stay as they were. "undo" puts back the rules that were
// live before the last publish from here.
const BUCKET = 'ecoair-portal.firebasestorage.app';
function rulesFile(name) {
  for (const p of [path.join(__dirname, '..', name), path.join(process.cwd(), name)]) { try { return fs.readFileSync(p, 'utf8'); } catch (e) {} }
  throw F.httpError(500, 'The rules file ' + name + ' was not deployed with the server.');
}
function liveText(rs) { return rs && rs.source && rs.source[0] ? String(rs.source[0].content || '') : ''; }
async function rules(tok, b) {
  if (!F.isPlatform(tok)) throw F.httpError(403, 'Only a platform admin can change the security rules.');
  const sr = F.admin.securityRules(F.app());
  const mine = { db: rulesFile('firestore.rules'), files: rulesFile('storage.rules') };
  const live = async () => {
    const [d, f] = await Promise.all([sr.getFirestoreRuleset().catch(() => null), sr.getStorageRuleset(BUCKET).catch(() => null)]);
    return { d, f, db: !!d && liveText(d).trim() === mine.db.trim(), files: !!f && liveText(f).trim() === mine.files.trim() };
  };
  const ref = F.db().doc('platform_ops/rules');
  if (b.op === 'status') {
    const l = await live(); const h = await ref.get();
    return { ok: true, db: l.db, files: l.files, canUndo: !!(h.exists && h.data().prevDb), publishedAt: h.exists ? h.data().publishedAt || null : null };
  }
  if (b.op === 'publish') {
    const l = await live();
    let dbOut, filesOut;
    try { dbOut = l.db ? 'already live' : (await sr.releaseFirestoreRulesetFromSource(mine.db), 'published'); }
    catch (e) { throw F.httpError(400, 'Google refused the database rules, so nothing changed: ' + String(e.message || e).slice(0, 300)); }
    try { filesOut = l.files ? 'already live' : (await sr.releaseStorageRulesetFromSource(mine.files, BUCKET), 'published'); }
    catch (e) { filesOut = 'refused: ' + String(e.message || e).slice(0, 300); }
    if (!l.db || !l.files) await ref.set({ prevDb: l.d ? l.d.name : null, prevFiles: l.f ? l.f.name : null, publishedAt: new Date().toISOString(), by: tok.email || tok.uid });
    return { ok: true, db: dbOut, files: filesOut };
  }
  if (b.op === 'undo') {
    const h = await ref.get();
    if (!h.exists || !h.data().prevDb) throw F.httpError(400, 'There is nothing to undo.');
    const d = h.data();
    await sr.releaseFirestoreRuleset(d.prevDb);
    if (d.prevFiles) await sr.releaseStorageRuleset(d.prevFiles, BUCKET);
    await ref.set({ prevDb: null, prevFiles: null, undoneAt: new Date().toISOString() }, { merge: true });
    return { ok: true };
  }
  throw F.httpError(400, 'Unknown rules step.');
}

module.exports = F.wrap(async (req, res) => {
  if (req.method !== 'POST') return F.send(res, 405, { ok: false, error: 'Use POST.' });
  const b = F.body(req);
  if (b.action === 'ensure') return F.send(res, 200, await ensure(b));
  if (b.action === 'claimInvite') return F.send(res, 200, await claimInvite(req, b));
  const tok = await F.caller(req);
  if (b.action === 'createCompany') return F.send(res, 200, await createCompany(tok, b));
  if (b.action === 'invite') return F.send(res, 200, await invite(tok, b));
  if (b.action === 'update') return F.send(res, 200, await update(tok, b));
  if (b.action === 'nextNumber') return F.send(res, 200, await nextNumber(tok, b));
  if (b.action === 'unionMembers') return F.send(res, 200, await unionMembers(tok, b));
  if (b.action === 'rules') return F.send(res, 200, await rules(tok, b));
  F.send(res, 400, { ok: false, error: 'Unknown action.' });
});
