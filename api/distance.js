/* Road distances for the driving log book.
 *
 * POST /api/distance  with "Authorization: Bearer <Firebase ID token>"
 *   { action: 'geocode', cid, address }            -> { lat, lng }
 *   { action: 'legs', cid, points: [address, ...] } -> { legs: [{ km }], km }
 *
 * Addresses are turned into map points once and cached (by a hash, never the address text), and so is
 * each pair's road distance, so the same home-to-site trip is only ever looked up once.
 *
 * Provider: Google Maps if GOOGLE_MAPS_API_KEY is set in Vercel (Geocoding API + Routes API enabled),
 * otherwise OpenStreetMap's free services (Nominatim + OSRM), which are fine for a small crew's
 * daily use but come with no guarantee.
 */
const crypto = require('crypto');
const F = require('./_lib/fb');

const norm = a => String(a || '').toLowerCase().replace(/\s+/g, ' ').trim();
const hash = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);
const UA = 'EcoAirPortal/1.0 (staff driving log)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
// OpenStreetMap's free geocoder asks for at most one request a second.
let lastOsm = 0;
async function osmTurn() { const wait = lastOsm + 1100 - Date.now(); if (wait > 0) await sleep(wait); lastOsm = Date.now(); }

async function geocodeRaw(address) {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (key) {
    const u = 'https://maps.googleapis.com/maps/api/geocode/json?region=ca&address=' + encodeURIComponent(address) + '&key=' + encodeURIComponent(key);
    const j = await (await fetch(u)).json();
    const r = j.results && j.results[0];
    if (!r) return null;
    return { lat: r.geometry.location.lat, lng: r.geometry.location.lng };
  }
  await osmTurn();
  const u = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ca&q=' + encodeURIComponent(address);
  const res = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
  if (!res.ok) throw F.httpError(502, 'The map service is busy. Try again in a minute.');
  const j = await res.json();
  if (!j[0]) return null;
  return { lat: parseFloat(j[0].lat), lng: parseFloat(j[0].lon) };
}

async function routeKmRaw(a, b) {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (key) {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.distanceMeters' },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } },
        destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
        travelMode: 'DRIVE'
      })
    });
    const j = await res.json();
    const m = j.routes && j.routes[0] && j.routes[0].distanceMeters;
    if (m == null) return null;
    return Math.round(m / 100) / 10;
  }
  const u = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`;
  const res = await fetch(u, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw F.httpError(502, 'The route service is busy. Try again in a minute.');
  const j = await res.json();
  const m = j.routes && j.routes[0] && j.routes[0].distance;
  if (m == null) return null;
  return Math.round(m / 100) / 10;
}

async function geocode(cid, address) {
  const k = hash(norm(address));
  const ref = F.db().doc(`companies/${cid}/geo_cache/${k}`);
  const d = await ref.get();
  if (d.exists) return d.data().ok === false ? null : { lat: d.data().lat, lng: d.data().lng };
  const p = await geocodeRaw(address);
  await ref.set(p ? { lat: p.lat, lng: p.lng, at: new Date().toISOString() } : { ok: false, at: new Date().toISOString() });
  return p;
}

async function legKm(cid, a, b) {
  if (norm(a) === norm(b)) return 0;
  const ka = hash(norm(a)), kb = hash(norm(b));
  const id = ka < kb ? ka + '_' + kb : kb + '_' + ka;
  const ref = F.db().doc(`companies/${cid}/dist_cache/${id}`);
  const d = await ref.get();
  if (d.exists) return d.data().km;
  const pa = await geocode(cid, a);
  const pb = await geocode(cid, b);
  if (!pa || !pb) return null;
  const km = await routeKmRaw(pa, pb);
  if (km != null) await ref.set({ km, at: new Date().toISOString() });
  return km;
}

module.exports = F.wrap(async (req, res) => {
  if (req.method !== 'POST') return F.send(res, 405, { ok: false, error: 'Use POST.' });
  const tok = await F.caller(req);
  const b = F.body(req);
  const cid = F.checkCid(b.cid);
  if (!(await F.activeMember(cid, tok.uid)) && !F.isPlatform(tok)) throw F.httpError(403, 'Your account is not active in this company.');
  if (b.action === 'geocode') {
    const a = String(b.address || '').trim();
    if (a.length < 5 || a.length > 200) throw F.httpError(400, 'Enter a full street address.');
    const p = await geocode(cid, a);
    if (!p) throw F.httpError(404, 'Couldn\'t find that address on the map. Add the city and postal code.');
    return F.send(res, 200, { ok: true, lat: p.lat, lng: p.lng });
  }
  if (b.action === 'legs') {
    const pts = (Array.isArray(b.points) ? b.points : []).map(x => String(x || '').trim()).filter(Boolean);
    if (pts.length < 2) return F.send(res, 200, { ok: true, legs: [], km: 0 });
    if (pts.length > 12) throw F.httpError(400, 'That\'s more stops than one day allows (12).');
    const legs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const km = await legKm(cid, pts[i], pts[i + 1]);
      if (km == null) throw F.httpError(404, `Couldn't map the drive from "${pts[i]}" to "${pts[i + 1]}". Check both addresses have a street, city and postal code.`);
      legs.push({ km });
    }
    const total = Math.round(legs.reduce((s, l) => s + l.km, 0) * 10) / 10;
    return F.send(res, 200, { ok: true, legs, km: total });
  }
  F.send(res, 400, { ok: false, error: 'Unknown action.' });
});
