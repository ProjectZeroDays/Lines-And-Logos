/* business-modules — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const twilio = require('../lib/twilio');

module.exports = function (ctx) {
const { DB_FILE, ROOT, auth, body, json, logActivity, notify, parseMultipart, routes, save, hash, scryptHash, sendEmail, sendSms, uid, verifyPassword } = ctx;
ctx.rememberFact = rememberFact;   // hoisted: visible to modules loaded later
ctx.memorySearch = memorySearch;   // hoisted: visible to modules loaded later
ctx.memoryCaptureFromActivity = memoryCaptureFromActivity;   // hoisted: visible to modules loaded later
ctx.spendAudit = spendAudit;   // hoisted: visible to modules loaded later
ctx.spendLookup = spendLookup;   // hoisted: visible to modules loaded later
ctx.addAccountNote = addAccountNote;   // hoisted: visible to modules loaded later
ctx.weeklyMemo = weeklyMemo;   // hoisted: visible to modules loaded later
ctx.capacity = capacity;   // hoisted: visible to modules loaded later
ctx.equipmentAlerts = equipmentAlerts;   // hoisted: visible to modules loaded later
ctx.seoAudit = seoAudit;   // hoisted: visible to modules loaded later
/* ================= PERSISTENT MEMORY BANK ================= */
function rememberFact(text, source){
  const t = String(text||'').trim().slice(0,500);
  if (t.length < 10) return null;
  const dup = (ctx.db.memoryBank||[]).find(m => m.text === t);
  if (dup) return dup;
  const fact = { id: uid('mem'), text: t, source: String(source||'').slice(0,60), learnedAt: new Date().toISOString() };
  (ctx.db.memoryBank ||= []).push(fact);
  if (ctx.db.memoryBank.length > 800) ctx.db.memoryBank = ctx.db.memoryBank.slice(-800);
  return fact;
}
function memorySearch(q){
  const words = String(q||'').toLowerCase().split(/\W+/).filter(w => w.length > 3);
  return (ctx.db.memoryBank||[]).filter(m => words.some(w => m.text.toLowerCase().includes(w))).slice(-3).reverse();
}
function memoryCaptureFromActivity(){
  for (const a of ctx.db.activity.slice(-40)){
    if (/qualified|referred|signed|completed|won|approved|booked/i.test(a.text||'')) rememberFact(a.text, 'activity:' + (a.by||'system'));
  }
}
routes['GET /api/memory'] = async (req,res) => json(res,200,(ctx.db.memoryBank||[]).slice(-200).reverse());
routes['POST /api/memory'] = async (req,res) => { const b = await body(req); const f = rememberFact(b.text, b.source || 'manual'); save(); json(res,201,{ fact: f }); };
routes['DELETE /api/memory'] = async (req,res) => { const b = await body(req); ctx.db.memoryBank = (ctx.db.memoryBank||[]).filter(m => m.id !== b.id); save(); json(res,200,{ ok:true }); };

/* ================= SPEND AUDIT + TRANSACTION Q&A ================= */
function spendAudit(){
  const alerts = [];
  const subs = {};
  for (const e of ctx.db.expenses || []){
    const who = String(e.vendor || e.category || 'unknown').toLowerCase().trim();
    (subs[who] ||= []).push(e);
  }
  for (const [who, list] of Object.entries(subs)){
    if (list.length >= 3 && /sub|monthly|annual|saas|software|host|insur|rent/i.test(who)){
      const monthly = list.slice(-3).reduce((s,e) => s + Number(e.amount||0), 0) / 3;
      alerts.push({ type:'subscription', severity: monthly > 300 ? 'review' : 'info', vendor: who,
        message:`"${who}" looks recurring (~$${monthly.toFixed(0)}/mo avg, ${list.length} charges). Verify it's still needed; approve removal before canceling anything.` });
    }
    const amounts = list.map(e => Number(e.amount||0));
    const avg = amounts.reduce((a,b) => a + b, 0) / (amounts.length || 1);
    for (const e of list){
      if (avg > 0 && Number(e.amount) > avg * 2.5 && Number(e.amount) > 100)
        alerts.push({ type:'anomaly', severity:'review', vendor: who,
          message:`Unusually large "${who}" charge of $${e.amount} (typical ~$${avg.toFixed(0)}). Pull invoice ${e.id} and confirm with the vendor.` });
    }
  }
  for (const e of ctx.db.expenses || []){
    const dup = (ctx.db.expenses||[]).find(x => x.id !== e.id
      && String(x.vendor||'').toLowerCase() === String(e.vendor||'').toLowerCase()
      && Number(x.amount) === Number(e.amount)
      && Math.abs(new Date(x.date||x.at||0) - new Date(e.date||e.at||0)) < 7 * 86400000);
    if (dup) alerts.push({ type:'duplicate', severity:'review', vendor: e.vendor,
      message:`Possible duplicate: two "${e.vendor}" charges of $${e.amount} within 7 days (${e.id} / ${dup.id}). Verify before paying twice.` });
  }
  ctx.db.financialAlerts = alerts.slice(0,50);
  return alerts;
}
function spendLookup(q){
  const t = String(q||'').toLowerCase();
  const amt = /(\$?\d[\d,]*(?:\.\d{2})?)/.exec(t);
  let hits = [];
  if (amt){
    const n = parseFloat(amt[1].replace(/[$,]/g,''));
    hits = (ctx.db.expenses||[]).filter(e => Math.abs(Number(e.amount) - n) < 0.01);
  }
  if (!hits.length){
    const words = t.split(/\W+/).filter(w => w.length > 3);
    hits = (ctx.db.expenses||[]).filter(e => words.some(w => String(e.vendor||e.category||'').toLowerCase().includes(w)));
  }
  if (!hits.length) return null;
  return hits.slice(0,5).map(e => `$${e.amount} → ${e.vendor||e.category||'unknown'} on ${String(e.date||e.at||'').slice(0,10)} (${e.category||'uncategorized'}) [${e.id}]`).join(' · ');
}
routes['GET /api/spend-audit'] = async (req,res) => json(res,200, spendAudit());

/* ---- automated db.json backups (timestamped, rotated, restorable) ---- */

/* ================= KIMI CLAW — coding-agent orchestration console ================= */
function clawConfig(){ return ctx.db.settings.claw ||= { repo:'ProjectZeroDays/lines-and-logos-business-os', branch:'main', agents:[], schedules:[], jobs:[] }; }
const CLAW_TASKS = ['feature','patch','docs-update','github-management','release-cut','seo-pass','dependency-audit'];
routes['GET /api/claw'] = async (req,res) => json(res,200, clawConfig());
routes['POST /api/claw/config'] = async (req,res) => {
  const b = await body(req); const c = clawConfig();
  if (b.repo) c.repo = String(b.repo).slice(0,120);
  if (b.branch) c.branch = String(b.branch).slice(0,60);
  if (b.agents != null) c.agents = (Array.isArray(b.agents) ? b.agents : String(b.agents).split(',')).map(s => s.trim()).filter(Boolean).slice(0,10);
  save(); json(res,200,{ ok:true, claw: c });
};
routes['POST /api/claw/run'] = async (req,res) => {
  const b = await body(req); const c = clawConfig();
  if (!CLAW_TASKS.includes(b.task)) return json(res,400,{ error:'task must be one of: ' + CLAW_TASKS.join(', ') });
  const job = { id: uid('claw'), task: b.task, brief: String(b.brief || '').slice(0,400), status: 'queued',
    assignedAgents: (b.agents || c.agents).slice(0,4), createdBy: (auth(req)||{}).email || 'admin', createdAt: new Date().toISOString() };
  c.jobs.unshift(job);
  if (c.jobs.length > 50) c.jobs = c.jobs.slice(0, 50);
  logActivity('Kimi Claw: ' + job.task + ' job queued (' + job.id + ')');
  notify('admin', 'Kimi Claw job queued', job.task + ' — ' + job.brief.slice(0, 80));
  save(); json(res,201,{ job });
};
routes['POST /api/claw/schedule'] = async (req,res) => {
  const b = await body(req); const c = clawConfig();
  if (!CLAW_TASKS.includes(b.task) || !b.cron) return json(res,400,{ error:'task + cron expression required' });
  const s = { id: uid('sch'), task: b.task, cron: String(b.cron).slice(0,40), brief: String(b.brief || '').slice(0,300), enabled: b.enabled !== false };
  c.schedules.push(s); save(); json(res,201,{ schedule: s });
};

/* ---- Google Workspace integration (storage / photos / video) ---- */
function gwsConfig(){ return ctx.db.settings.integrations = ctx.db.settings.integrations || {}, ctx.db.settings.integrations.gworkspace ||= { clientId:'', clientSecret:'', redirectUri:'', driveFolderPhotos:'', driveFolderVideo:'', connected:false }; }
routes['GET /api/gworkspace'] = async (req,res) => { const g = gwsConfig(); json(res,200,{ clientIdMasked: g.clientId ? g.clientId.slice(0,8)+'…' : '', connected: g.connected, folders:{ photos: g.driveFolderPhotos, video: g.driveFolderVideo } }); };
routes['POST /api/gworkspace'] = async (req,res) => {
  const b = await body(req); const g = gwsConfig();
  if (b.clientId != null) g.clientId = String(b.clientId);
  if (b.clientSecret != null) g.clientSecret = String(b.clientSecret);
  if (b.redirectUri != null) g.redirectUri = String(b.redirectUri);
  if (b.driveFolderPhotos != null) g.driveFolderPhotos = String(b.driveFolderPhotos);
  if (b.driveFolderVideo != null) g.driveFolderVideo = String(b.driveFolderVideo);
  save(); logActivity('Google Workspace settings updated'); json(res,200,{ ok:true, connected: g.connected });
};
/* OAuth handshake placeholder — completes when credentials are provided:
   1) GET https://accounts.google.com/o/oauth2/v2/auth?client_id=…&scope=https://www.googleapis.com/auth/drive.readonly&response_type=code&redirect_uri=…
   2) POST /token exchange → store refresh token → g.connected = true
   Wire-up lives behind the same config; nothing calls Google until connected. */

/* ================= GOOGLE SUITE (Maps, Business, Docs/Sheets/Slides/Calendar, Gemini backup) ================= */
function googleConfig(){ const I = ctx.db.settings.integrations = ctx.db.settings.integrations || {}; return I.google ||= { mapsKey:'', businessProfileId:'', calendarId:'', docsFolder:'', sheetsFolder:'', slidesFolder:'', geminiKey:'', connected:false }; }
routes['GET /api/google'] = async (req,res) => { const g = googleConfig();
  json(res,200,{ mapsKeySet: !!g.mapsKey, businessProfileId: g.businessProfileId, calendarId: g.calendarId,
    folders: { docs: g.docsFolder, sheets: g.sheetsFolder, slides: g.slidesFolder },
    geminiKeyMasked: g.geminiKey ? g.geminiKey.slice(0,10) + '…' : '', connected: g.connected }); };
routes['POST /api/google'] = async (req,res) => {
  const b = await body(req); const g = googleConfig();
  for (const k of ['mapsKey','businessProfileId','calendarId','docsFolder','sheetsFolder','slidesFolder','geminiKey'])
    if (b[k] != null) g[k] = String(b[k]).slice(0, 200);
  save(); logActivity('Google suite settings updated'); json(res,200,{ ok:true, connected: g.connected });
};
/* Gemini as AI backup: paste the same key into Admin → Settings → AI Providers (Gemini preset) and
   add it as a fallback in the routing table — auto-routing will use it when the primary is down. */

/* ---- Google Maps distance/miles (fallback: built-in city table) ---- */
const CITY_COORDS = { 'memphis, tn':[35.15,-90.05],'memphis':[35.15,-90.05],'nashville, tn':[36.16,-86.78],'little rock, ar':[34.75,-92.29],'jackson, tn':[35.61,-88.82],'jackson, ms':[32.30,-90.18],'birmingham, al':[33.52,-86.80],'huntsville, al':[34.73,-86.59],'tupelo, ms':[34.26,-88.70],'jonesboro, ar':[35.84,-90.70],'paducah, ky':[37.08,-88.60],'hot springs, ar':[34.50,-93.05],'cape girardeau, mo':[37.30,-89.52],'st. louis, mo':[38.63,-90.20],'louisville, ky':[38.25,-85.76],'chattanooga, tn':[35.05,-85.31],'atlanta, ga':[33.75,-84.39],'tulsa, ok':[36.15,-95.99],'new orleans, la':[29.95,-90.07] };
function haversineMi(a, b){ const R = 3958.8, rad = x => x * Math.PI / 180;
  const dLat = rad(b[0]-a[0]), dLon = rad(b[1]-a[1]);
  const h = Math.sin(dLat/2)**2 + Math.cos(rad(a[0]))*Math.cos(rad(b[0]))*Math.sin(dLon/2)**2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h))); }
routes['GET /api/maps/distance'] = async (req,res) => {
  const q = new URL(req.url, 'http://x');
  const from = (q.searchParams.get('from') || 'memphis, tn').toLowerCase().trim();
  const to = (q.searchParams.get('to') || '').toLowerCase().trim();
  if (!to) return json(res,400,{ error:'?to=city required' });
  const g = googleConfig();
  if (g.mapsKey){   // Google Distance Matrix (driving miles)
    try {
      const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${encodeURIComponent(from)}&destinations=${encodeURIComponent(to)}&units=imperial&key=${g.mapsKey}`;
      const j = await (await fetch(url)).json();
      const el = j.rows && j.rows[0] && j.rows[0].elements && j.rows[0].elements[0];
      if (el && el.status === 'OK') return json(res,200,{ source:'google', from, to, miles: Math.round(Number(el.distance.value) / 1609.34), duration: el.duration.text });
    } catch (e) { /* fall through to the built-in table */ }
  }
  const A = CITY_COORDS[from], Bm = CITY_COORDS[to];
  if (!A || !Bm) return json(res,404,{ error:'Unknown city — add a Google Maps key for arbitrary addresses, or use one of the 18 service-area cities.' });
  const miles = haversineMi(A, Bm);
  json(res,200,{ source:'built-in-table', from, to, miles, withinServiceArea: miles <= 400 });
};

/* ---- Video meetings (Jitsi rooms — zero-infra WebRTC; swap for a self-hosted SFU later if needed) ---- */
routes['POST /api/video/meeting'] = async (req,res) => {
  const b = await body(req);
  if (!b.with || !b.when) return json(res,400,{ error:'"with" and "when" are required' });
  const room = 'lines-logos-' + crypto.randomBytes(4).toString('hex');
  const link = 'https://meet.jit.si/' + room;
  ctx.db.events.push({ id: uid('ev'), title: 'Video call: ' + String(b.with), when: String(b.when), link });
  notify('admin', 'Video meeting scheduled', 'With ' + b.with + ' at ' + b.when + ' — ' + link);
  if (b.email) sendEmail(String(b.email), 'Your Lines & Logos video call', `Hi,\n\nYour video call is scheduled for ${b.when}.\nJoin here: ${link}\n\nWorks in any browser — no install needed.`);
  logActivity('Video meeting scheduled with ' + b.with);
  save(); json(res,201,{ link, room, when: b.when });
};

/* ================= CUSTOMER ACCOUNTS (portal v2: username+password, 2FA, passkeys) ================= */
function customerAccounts(){ return ctx.db.customerAccounts ||= []; }
function findAccount(idOrUser){ return customerAccounts().find(a => a.id === idOrUser || a.username.toLowerCase() === String(idOrUser).toLowerCase()); }
function accountSession(req){ const t = req.headers['authorization']; if (!t || !t.startsWith('Bearer cust_')) return null; return customerAccounts().find(a => a.sessions && a.sessions.includes(t.slice(7))) || null; }
function issueAccountSession(a){ const s = 'cust_' + crypto.randomBytes(18).toString('hex'); (a.sessions ||= []).push(s); if (a.sessions.length > 5) a.sessions = a.sessions.slice(-5); save(); return s; }
/* TOTP (RFC 6238) */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32encode = (buf) => { let bits = 0, val = 0, out = ''; for (const b of buf){ val = (val << 8) | b; bits += 8; while (bits >= 5){ out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(val << (5 - bits)) & 31]; return out; };
const b32decode = (s) => { let bits = 0, val = 0; const out = []; for (const ch of s.toUpperCase().replace(/=+$/,'')){ const i = B32.indexOf(ch); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8){ out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
function totpCode(secret, at = Date.now()){
  const counter = Math.floor(at / 1000 / 30);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(buf).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h[off] & 0x7f) << 24 | h[off+1] << 16 | h[off+2] << 8 | h[off+3]) % 1000000;
  return String(code).padStart(6, '0');
}
function verifyTotp(secret, code){
  for (const drift of [-1, 0, 1]) if (totpCode(secret, Date.now() + drift * 30000) === String(code).trim()) return true;
  return false;
}
/* WebAuthn / passkeys (platform authenticator; attestation "none") */
function wAuthnRp(){ return { name: 'Lines & Logos', id: 'linesandlogosteam.com' }; }
function webauthnChallenge(a){ a.webauthnCh ||= {}; const c = crypto.randomBytes(32).toString('base64url'); a.webauthnCh[c] = Date.now(); return c; }

routes['POST /api/auth/register'] = async (req,res) => {
  const b = await body(req);
  const username = String(b.username || '').trim();
  if (!/^[a-zA-Z0-9_.-]{3,30}$/.test(username)) return json(res,400,{ error:'Username: 3–30 chars, letters/numbers/._-' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(b.email || ''))) return json(res,400,{ error:'Valid email required' });
  if (String(b.password || '').length < 12) return json(res,400,{ error:'Password must be at least 12 characters' });
  if (findAccount(username) || customerAccounts().find(x => x.email.toLowerCase() === String(b.email).toLowerCase()))
    return json(res,409,{ error:'Username or email already registered' });
  const a = { id: uid('ca'), username, email: String(b.email).slice(0,120), phone: String(b.phone || '').slice(0,30),
    pass: scryptHash(b.password), totpSecret: null, totpEnabled: false, passkeys: [], sessions: [],
    photoAuthority: true, company: { name:'', logo:'', banner:'', details:'' }, personal: {},
    disputes: [], modifyRequests: [], createdAt: new Date().toISOString() };
  customerAccounts().push(a);
  const s = issueAccountSession(a);
  logActivity('Customer account registered: ' + username); save();
  json(res,201,{ token: s, account: accountPublic(a), totpSetup: null });
};
function esc(s){ return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }   // HTML-escape for generated documents
function accountPublic(a){ return { id:a.id, username:a.username, email:a.email, phone:a.phone, totpEnabled:!!a.totpEnabled,
  passkeyCount:(a.passkeys||[]).length, photoAuthority: a.photoAuthority !== false, company: a.company, personal: a.personal,
  alerts: a.alerts || { jobs:true, invoices:true, marketing:false, sms:false, aiNotes:true } }; }

routes['POST /api/auth/login'] = async (req,res) => {
  const b = await body(req);
  const a = findAccount(String(b.username || ''));
  if (!a || !verifyPassword(b.password, a.pass)) return json(res,401,{ error:'Invalid credentials' });
  if (a.totpEnabled) return json(res,200,{ twoFactorRequired: true, pendingToken: crypto.randomBytes(16).toString('hex'), methods: ['totp','sms','passkey'] , _a: a.id });
  json(res,200,{ token: issueAccountSession(a), account: accountPublic(a) });
};
routes['POST /api/auth/2fa'] = async (req,res) => {
  const b = await body(req); const a = ctx.db.customerAccounts.find(x => x.id === b._aId) || findAccount(b.username || '');
  if (!a) return json(res,401,{ error:'Invalid credentials' });
  if (b.method === 'totp'){
    if (!a.totpSecret || !verifyTotp(a.totpSecret, b.code)) return json(res,401,{ error:'Invalid authenticator code' });
  } else if (b.method === 'sms'){
    if (!twilio.configured()) return json(res,501,{ configured:false, error:'SMS verification is not configured' });
    if (!b.code){   // step 1: send a single-use code (stored hashed, 5 min, 5 attempts)
      if (a._smsSentAt && Date.now() - a._smsSentAt < 30e3) return json(res,429,{ error:'Please wait before requesting another code' });
      const code = String(crypto.randomInt(100000, 1000000));
      a._smsHash = hash(code); a._smsExp = Date.now() + 300e3; a._smsTries = 0; a._smsSentAt = Date.now();
      sendSms(a.phone, 'Lines & Logos login code: ' + code, true); save();
      return json(res,200,{ sent:true });
    }
    if (!a._smsHash || Date.now() > a._smsExp || (a._smsTries = (a._smsTries || 0) + 1) > 5) { delete a._smsHash; save(); return json(res,401,{ error:'Code expired — request a new one' }); }
    if (hash(String(b.code)) !== a._smsHash) { save(); return json(res,401,{ error:'Invalid SMS code' }); }
    delete a._smsHash; save();
  } else return json(res,400,{ error:'Unsupported 2FA method' });
  json(res,200,{ token: issueAccountSession(a), account: accountPublic(a) });
};
routes['POST /api/auth/totp/setup'] = async (req,res) => {   // must be logged in
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  a.totpSecret = b32encode(crypto.randomBytes(20));
  save();
  json(res,200,{ secret: a.totpSecret, uri: `otpauth://totp/Lines%26Logos:${encodeURIComponent(a.username)}?secret=${a.totpSecret}&issuer=Lines%26Logos` });
};
routes['POST /api/auth/totp/enable'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const b = await body(req);
  if (!verifyTotp(a.totpSecret, b.code)) return json(res,400,{ error:'Code does not match — check your authenticator app' });
  a.totpEnabled = true; save(); json(res,200,{ ok:true });
};
/* passkey registration + assertion */
routes['POST /api/auth/passkey/register'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const challenge = webauthnChallenge(a);
  json(res,200,{ publicKey: { challenge: Buffer.from(challenge, 'base64url').toString('base64'), rp: wAuthnRp(),
    user: { id: Buffer.from(a.id).toString('base64'), name: a.username, displayName: a.username },
    pubKeyCredParams: [{ type:'public-key', alg:-7 }, { type:'public-key', alg:-257 }], timeout: 60000, attestation: 'none',
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' } } });
};
routes['POST /api/auth/passkey/complete'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const b = await body(req);   // {id, publicKey, algorithm}
  if (!b.id || !b.publicKey) return json(res,400,{ error:'Passkey credential missing' });
  a.passkeys.push({ id: String(b.id).slice(0,200), publicKey: String(b.publicKey).slice(0,400), createdAt: new Date().toISOString() });
  save(); json(res,200,{ ok:true, passkeyCount: a.passkeys.length });
};
routes['GET /api/auth/passkey/challenge'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const challenge = webauthnChallenge(a);
  json(res,200,{ challenge: Buffer.from(challenge, 'base64url').toString('base64'), allowCredentials: (a.passkeys||[]).map(p => ({ type:'public-key', id: p.id })) });
};
routes['GET /api/account'] = async (req,res) => { const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' }); json(res,200, accountPublic(a)); };
routes['PUT /api/account'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const b = await body(req);
  if (b.company) a.company = { ...a.company, ...Object.fromEntries(Object.entries(b.company).map(([k,v]) => [k, typeof v === 'string' ? v.slice(0, 40000) : v])) };
  if (b.personal) a.personal = { ...a.personal, ...b.personal };
  if (b.photoAuthority != null) a.photoAuthority = !!b.photoAuthority;
  save(); json(res,200, accountPublic(a));
};
routes['POST /api/account/alerts'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const b = await body(req);
  a.alerts = { jobs: b.jobs !== false, invoices: b.invoices !== false, marketing: !!b.marketing, sms: !!b.sms, aiNotes: b.aiNotes !== false };
  save(); json(res,200,{ ok:true, alerts: a.alerts });
};
routes['GET /api/account/notes'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  json(res,200, (a.notes || []).slice(-40).reverse());
};
/* invoices going back one year, matched to this account */
function invoicesForAccount(a){
  const yearAgo = Date.now() - 365 * 86400000;
  return (ctx.db.invoices || []).filter(i => {
    const issued = new Date(i.issued || i.at || i.date || 0).getTime();
    if (issued < yearAgo) return false;
    const who = String(i.customer || i.customerEmail || '').toLowerCase();
    return who && (who === String(a.company.name || '').toLowerCase() || who === a.email.toLowerCase() || String(i.customerEmail || '').toLowerCase() === a.email.toLowerCase());
  });
}
routes['GET /api/account/invoices'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  json(res,200, invoicesForAccount(a));
};
routes['GET /api/account/invoice-download'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
  const inv = invoicesForAccount(a).find(i => i.id === id);
  if (!inv) return json(res,404,{ error:'Invoice not found (invoices are available for one year from issue).' });
  const company = ctx.db.settings.company || {};
  const paid = inv.status === 'paid';
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Invoice ${inv.id}</title>
<style>body{font-family:Georgia,serif;max-width:720px;margin:40px auto;color:#111;line-height:1.6}h1{font-size:24px;margin:0}h2{font-size:13px;letter-spacing:.14em;text-transform:uppercase;margin:26px 0 8px}table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:9px 8px;border-bottom:1px solid #ccc;text-align:left}th{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#555}.stamp{position:absolute;top:60px;right:60px;border:3px solid ${paid ? '#16a34a' : '#d97706'};color:${paid ? '#16a34a' : '#d97706'};font-weight:800;font-size:20px;letter-spacing:.2em;padding:6px 16px;transform:rotate(-8deg);text-transform:uppercase}.total{font-size:17px;font-weight:800}</style></head><body>
<div style="display:flex;justify-content:space-between;align-items:flex-start"><div><h1>Lines &amp; Logos</h1><p style="font-size:12px;margin:4px 0 0">${esc(company.address || 'Memphis, TN')}<br>${esc(company.email || 'info@linesandlogos.team')}</p></div>
<div style="text-align:right"><b style="font-size:18px">INVOICE ${inv.id}</b><br><span style="font-size:12px">Issued: ${esc(inv.issued || '')}</span></div></div>
<div class="stamp">${paid ? 'Paid' : inv.status}</div>
<h2>Bill to</h2><p style="font-size:13px">${esc(inv.customer || inv.customerEmail || a.company.name || a.username)}</p>
<h2>Line items</h2><table><tr><th>Description</th><th>Amount</th></tr>
${(inv.items && inv.items.length ? inv.items : [{ description: 'Contract work — ' + inv.id, amount: inv.total || inv.amount }]).map(it => `<tr><td>${esc(it.description)}</td><td>${fmtMoney(it.amount)}</td></tr>`).join('')}
<tr><td class="total">Total due</td><td class="total">${fmtMoney(inv.total || inv.amount)}</td></tr></table>
<p style="font-size:11.5px;color:#555;margin-top:26px">Payment terms as stated in your contract. Questions or disputes: info@linesandlogos.team. Thank you for your business.</p>
</body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
    'Content-Disposition': `attachment; filename="invoice-${inv.id}.html"` });
  res.end(html);
};
const fmtMoney = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function addAccountNote(account, text, source){
  (account.notes ||= []).push({ id: uid('nt'), at: new Date().toISOString(), text: String(text).slice(0,220), source: source || 'ai' });
  if (account.notes.length > 60) account.notes = account.notes.slice(-60);
}
routes['GET /api/account/export'] = async (req,res) => {   // download all personal/business data
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const photos = (ctx.db.gallery || []).filter(g => g.customerId === a.id);
  json(res,200,{ exportedAt: new Date().toISOString(), account: accountPublic(a), photos, jobs: ctx.db.jobs.filter(j => j.customerId === a.id), invoices: ctx.db.invoices.filter(i => i.customer === a.company.name || i.email === a.email) });
};
routes['DELETE /api/account'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  ctx.db.customerAccounts = customerAccounts().filter(x => x.id !== a.id);
  ctx.db.gallery = (ctx.db.gallery || []).filter(g => g.customerId !== a.id);
  logActivity('Customer account deleted: ' + a.username); save();
  json(res,200,{ ok:true, deleted: true });
};
routes['POST /api/account/photo'] = async (req,res) => {   // multipart logo/banner (≤800KB → data URL)
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const mp = await parseMultipart(req, 1024 * 1024);
  const f = mp.file; if (!f || !/^image\//.test(f.contentType)) return json(res,400,{ error:'Image file required' });
  if (f.data.length > 800 * 1024) return json(res,400,{ error:'Image exceeds 800KB' });
  const field = mp.fields['field'] === 'banner' ? 'banner' : 'logo';
  a.company[field] = `data:${f.contentType};base64,` + f.data.toString('base64');
  save(); json(res,200,{ ok:true, field });
};
routes['GET /api/blog'] = async (req,res) => {   // AI-written posts for the right rail
  ctx.db.blogPosts ||= [
    { id:'bp1', title:'How long does a gym floor refinish take?', body:'A court restripe is usually a one-day job; a full sand-and-finish typically runs about a week depending on square footage, coats, and cure time. Your written estimate states exact dates — and we schedule around your events calendar.', at:'2026-11-18' },
    { id:'bp2', title:'What schools should ask before hiring a floor contractor', body:'Ask for a written estimate valid at least 14 days, photo documentation of every phase, cure-time guarantees in writing, and a named crew lead. Every Lines & Logos project includes all four.', at:'2026-11-16' },
    { id:'bp3', title:'Spring floor-care checklist for athletic directors', body:'Check high-traffic lane wear, pad seams, and baseline tape before playoff season. Catching wear early turns a refinish into a recoat — a fraction of the cost and downtime.', at:'2026-11-12' }
  ];
  json(res,200, ctx.db.blogPosts);
};
routes['POST /api/account/job-photo'] = async (req,res) => {   // customer/contractor job photos → approval queue
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const mp = await parseMultipart(req, 6 * 1024 * 1024);
  const f = mp.file;
  if (!f || !/^image\//.test(f.contentType)) return json(res,400,{ error:'Image required' });
  const rel = 'data/uploads/job-' + a.id + '-' + Date.now() + '.jpg';
  fs.writeFileSync(path.join(ROOT, rel), f.data);
  (ctx.db.gallery ||= []).push({ id: uid('g'), customerId: a.id, url: rel, caption: String(mp.fields['caption'] || '').slice(0,120), uploadedBy: a.username, status: 'pending', uploadedAt: new Date().toISOString() });
  notify('admin', 'Job photo pending approval', a.username + ' uploaded a job photo');
  save(); json(res,201,{ ok:true, pending: true });
};
routes['GET /api/account/photos'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  json(res,200, (ctx.db.gallery || []).filter(g => g.customerId === a.id));
};
routes['POST /api/account/dispute'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const b = await body(req);
  if (!b.invoiceId || !b.reason) return json(res,400,{ error:'invoiceId and reason required' });
  const d = { id: uid('dsp'), invoiceId: b.invoiceId, reason: String(b.reason).slice(0,500), amount: Number(b.amount || 0), status: 'open', remediation: null, createdAt: new Date().toISOString() };
  a.disputes.unshift(d);
  notify('admin', 'Bill dispute opened', a.username + ' disputes ' + b.invoiceId + ': ' + String(b.reason).slice(0,80));
  logActivity('Bill dispute: ' + a.username + ' → ' + b.invoiceId); save();
  json(res,201,{ dispute: d });
};
routes['POST /api/account/modify-request'] = async (req,res) => {
  const a = accountSession(req); if (!a) return json(res,401,{ error:'Login required' });
  const b = await body(req);
  const job = ctx.db.jobs.find(j => j.id === b.jobId);
  if (!job) return json(res,404,{ error:'Job not found' });
  const days = Math.ceil((new Date(job.when || job.due) - Date.now()) / 86400000);
  if (days > 3) return json(res,400,{ error:'Appointments can only be modified within 3 days of the job date (yours is in ' + days + ' days). Partial-refund policy applies to changes made inside the window.' });
  const r = { id: uid('mod'), jobId: b.jobId, requested: String(b.requested || '').slice(0,300), status: 'pending', partialRefundNotice: true, createdAt: new Date().toISOString() };
  a.modifyRequests.unshift(r);
  notify('admin', 'Appointment modification requested', a.username + ' → ' + job.title);
  save(); json(res,201,{ request: r });
};

/* ================= AUTOMATION GAPS (blueprint Part 2) ================= */
function contractFlags(){
  const flags = [];
  for (const c of ctx.db.contracts || []){
    const id = c.id || c.title || 'untitled';
    if (c.status && c.status !== 'signed' && !c.signToken) flags.push(`Contract ${id} unsigned with no signing link`);
    const amt = Number(c.amount || c.value || 0);
    if (amt > 25000 && !c.depositPaid) flags.push(`Contract ${id} ($${amt.toLocaleString()}) has no recorded deposit`);
  }
  return flags.slice(0,5);
}
function weeklyMemo(){
  const weekAgo = Date.now() - 7 * 86400000;
  const newLeads = ctx.db.leads.filter(l => new Date(l.createdAt || 0) > weekAgo).length;
  const newQuotes = (ctx.db.quoteRequests || []).filter(q => new Date(q.at || q.createdAt || 0) > weekAgo).length;
  const paidInv = ctx.db.invoices.filter(i => i.status === 'paid' && new Date(i.paidAt || 0) > weekAgo);
  const paidSum = paidInv.reduce((s,i) => s + Number(i.total || i.amount || 0), 0);
  const unpaid = ctx.db.invoices.filter(i => i.status !== 'paid');
  const openDisputes = (ctx.db.customerAccounts || []).flatMap(a => a.disputes || []).filter(d => d.status !== 'resolved').length;
  const agentRuns = (ctx.db.agentAudits || []).filter(a => new Date(a.at) > weekAgo).length;
  const evalScore = ((ctx.db.settings.agentGovernance || {}).lastEval || {}).score;
  const memo = { id: uid('memo'), at: new Date().toISOString(), lines: [
    `Leads: +${newLeads} new (pipeline now ${ctx.db.leads.length})`,
    `Quotes: ${newQuotes} requested · Invoices: ${paidInv.length} paid ($${paidSum.toLocaleString()}) · ${unpaid.length} open`,
    `Jobs next 7 days: ${ctx.db.jobs.filter(j => j.when && new Date(j.when) > Date.now() && new Date(j.when) < Date.now() + 7 * 86400000).length} · Open disputes: ${openDisputes}`,
    `Agent actions: ${agentRuns} · Eval score: ${evalScore ?? '—'}%`,
    ...contractFlags().map(f => '⚠ ' + f)
  ] };
  (ctx.db.weeklyMemos ||= []).push(memo);
  if (ctx.db.weeklyMemos.length > 12) ctx.db.weeklyMemos = ctx.db.weeklyMemos.slice(-12);
  notify('admin', 'Weekly memo — ' + new Date().toLocaleDateString(), memo.lines.join('\n'));
  save();
  return memo;
}
routes['GET /api/weekly-memo'] = async (req,res) => json(res,200,{ memos: ctx.db.weeklyMemos || [] });
routes['POST /api/weekly-memo'] = async (req,res) => json(res,200, weeklyMemo());

function capacity(){
  const crews = Math.max(1, (ctx.db.employees || []).filter(e => e.status !== 'inactive').length);
  const byDay = {};
  for (const j of ctx.db.jobs || []){ if (!j.when) continue; const d = String(j.when).slice(0,10); (byDay[d] ||= []).push(j); }
  const today = new Date().toISOString().slice(0,10);
  const horizon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0,10);
  const days = Object.entries(byDay)
    .filter(([d]) => d >= today && d <= horizon)
    .map(([d, js]) => ({ date: d, jobs: js.length, overbooked: js.length > crews, titles: js.map(j => j.title || j.name) }))
    .sort((a,b) => a.date.localeCompare(b.date));
  return { crews, days, overbooked: days.filter(d => d.overbooked) };
}
routes['GET /api/capacity'] = async (req,res) => json(res,200, capacity());

routes['GET /api/equipment'] = async (req,res) => json(res,200, ctx.db.equipment || []);
routes['POST /api/equipment'] = async (req,res) => {
  const b = await body(req);
  if (!b.name) return json(res,400,{ error:'name required' });
  (ctx.db.equipment ||= []).push({ id: uid('eq'), name: String(b.name).slice(0,80), type: String(b.type || 'general').slice(0,40),
    status: String(b.status || 'available').slice(0,20), assignedJob: String(b.assignedJob || '').slice(0,40),
    maintenanceDue: String(b.maintenanceDue || '').slice(0,10), notes: String(b.notes || '').slice(0,200), createdAt: new Date().toISOString() });
  save(); json(res,201,{ ok:true, count: ctx.db.equipment.length });
};
function equipmentAlerts(){
  const soon = new Date(Date.now() + 14 * 86400000).toISOString().slice(0,10);
  const due = (ctx.db.equipment || []).filter(e => e.maintenanceDue && e.maintenanceDue <= soon && e.status !== 'maintenance');
  if (due.length) notify('admin', 'Equipment maintenance due', due.map(e => `${e.name} (due ${e.maintenanceDue})`).join(' · '));
  return due.length;
}
routes['POST /api/incidents'] = async (req,res) => {   // safety incident log
  const b = await body(req);
  if (!b.description) return json(res,400,{ error:'description required' });
  const inc = { id: uid('inc'), jobId: String(b.jobId || '').slice(0,40), severity: String(b.severity || 'minor'),
    description: String(b.description).slice(0,400), action: String(b.action || '').slice(0,300), at: new Date().toISOString() };
  (ctx.db.incidents ||= []).push(inc);
  notify('admin', 'Safety incident (' + inc.severity + ')', inc.description.slice(0,100));
  logActivity('Safety incident logged: ' + inc.severity); save();
  json(res,201,{ incident: inc });
};
routes['GET /api/incidents'] = async (req,res) => json(res,200, (ctx.db.incidents || []).slice(-50).reverse());

function healthScores(){
  return (ctx.db.customerAccounts || []).map(a => {
    let score = 100;
    const openDisp = (a.disputes || []).filter(d => d.status !== 'resolved').length;
    score -= openDisp * 25;
    const times = [new Date(a.createdAt || 0).getTime(), ...(a.notes || []).map(n => new Date(n.at || 0).getTime())];
    const idleDays = Math.round((Date.now() - Math.max(...times)) / 86400000);
    if (idleDays > 90) score -= 30;
    return { account: a.username, company: (a.company || {}).name || '', score: Math.max(0, score),
      tier: score >= 80 ? 'healthy' : score >= 55 ? 'watch' : 'at-risk', idleDays, openDisputes: openDisp };
  }).sort((x,y) => x.score - y.score);
}
routes['GET /api/health-scores'] = async (req,res) => json(res,200, healthScores());

routes['GET /api/winloss'] = async (req,res) => {
  const qr = ctx.db.quoteRequests || [];
  const converted = qr.filter(q => q.leadId).length;
  const stale = qr.filter(q => !q.leadId && Date.now() - new Date(q.at || q.createdAt || 0) > 30 * 86400000).length;
  json(res,200,{ total: qr.length, converted, stale, winRate: qr.length ? Math.round(converted / qr.length * 100) : 0 });
};

routes['GET /api/market-intel'] = async (req,res) => json(res,200, ctx.db.marketIntel || []);
routes['POST /api/market-intel'] = async (req,res) => {   // fed by Kimi Claw 'market-scan' jobs
  const b = await body(req);
  if (!b.summary) return json(res,400,{ error:'summary required' });
  (ctx.db.marketIntel ||= []).unshift({ id: uid('mi'), summary: String(b.summary).slice(0,300), source: String(b.source || 'claw').slice(0,60), at: new Date().toISOString() });
  if (ctx.db.marketIntel.length > 30) ctx.db.marketIntel = ctx.db.marketIntel.slice(0,30);
  save(); json(res,201,{ ok:true });
};

routes['POST /api/rotate-tokens'] = async (req,res) => {   // admin: invalidate every session (post-incident hygiene)
  for (const u of ctx.db.users){ u.token = crypto.randomBytes(24).toString('hex'); u.tokenAt = Date.now(); }
  logActivity('Security: all session tokens rotated by admin'); save();
  json(res,200,{ ok:true, rotated: ctx.db.users.length });
};
routes['GET /api/backups'] = async (req,res) => {
  const dir = path.join(ROOT, 'data', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const files = fs.readdirSync(dir).filter(f => f.startsWith('db-')).sort().reverse()
    .map(f => ({ file: f, bytes: fs.statSync(path.join(dir, f)).size, at: f.slice(3, 22) }));
  json(res,200, { backups: files, dir: 'data/backups' });
};
routes['POST /api/backups/restore'] = async (req,res) => {
  const b = await body(req);
  const file = String(b.file || '');
  if (!/^db-[\d-]+\.json$/.test(file)) return json(res,400,{ error:'Invalid backup file name' });
  const full = path.join(ROOT, 'data', 'backups', file);
  if (!fs.existsSync(full)) return json(res,404,{ error:'Backup not found' });
  const snapshot = fs.readFileSync(DB_FILE, 'utf8');
  try {
    const restored = JSON.parse(fs.readFileSync(full, 'utf8'));
    Object.keys(ctx.db).forEach(k => delete ctx.db[k]);
    Object.assign(ctx.db, restored);
    save();
    logActivity('Backup restored: ' + file);
    json(res,200,{ ok:true, restored: file });
  } catch (e) {
    fs.writeFileSync(DB_FILE, snapshot);   // never leave a torn file
    json(res,500,{ error:'Restore failed, original preserved: ' + String(e.message || e) });
  }
};

/* ================= SEO AUDIT (periodic, local files) ================= */
function seoAudit(){
  const pages = ['index.html','quotes.html','service-area.html','careers.html','gallery.html','case-studies.html','partners.html','legal.html','inquiries.html','customer.html'];
  const results = [];
  for (const pg of pages){
    try {
      const html = fs.readFileSync(path.join(ROOT, pg), 'utf8');
      const title = (/<title>([^<]*)<\/title>/.exec(html) || [])[1] || '';
      const desc = (/name="description" content="([^"]*)"/.exec(html) || [])[1] || '';
      const issues = [];
      if (!desc) issues.push('missing meta description');
      if (desc.length > 160) issues.push('description too long (' + desc.length + ' chars)');
      if (title.length < 10 || title.length > 65) issues.push('title length ' + title.length);
      if (!/canonical/.test(html)) issues.push('no canonical link');
      results.push({ page: pg, ok: issues.length === 0, issues, title, descLength: desc.length });
    } catch(e){ results.push({ page: pg, ok:false, issues:['file unreadable'] }); }
  }
  const score = Math.round(results.filter(r => r.ok).length / pages.length * 100);
  ctx.db.seoAudits ||= [];
  ctx.db.seoAudits.push({ id: uid('seo'), at: new Date().toISOString(), score, results });
  if (ctx.db.seoAudits.length > 30) ctx.db.seoAudits = ctx.db.seoAudits.slice(-30);
  return { score, results };
}
routes['GET /api/seo/audit'] = async (req,res) => json(res,200, seoAudit());

/* ================= CORPORATE BOOK (minutes, resolutions, charter, registered agent) ================= */
routes['GET /api/corporate'] = async (req,res) => json(res,200,{ documents: ctx.db.corporateDocs || [], filings: ctx.db.filings || [], registeredAgent: ctx.db.registeredAgent || { states: [], renewals: [], notes: '' } });
routes['POST /api/corporate/docs'] = async (req,res) => {
  const b = await body(req);
  if (!b.type || !b.title) return json(res,400,{ error:'type and title are required (type: minute | bank-resolution | charter | policy)' });
  const d = { id: uid('cd'), type: String(b.type).slice(0,40), title: String(b.title).slice(0,140),
    body: String(b.body||'').slice(0,8000), adoptedAt: String(b.adoptedAt||'').slice(0,10) || new Date().toISOString().slice(0,10),
    votesFor: Number(b.votesFor||0), votesAgainst: Number(b.votesAgainst||0), createdAt: new Date().toISOString() };
  (ctx.db.corporateDocs ||= []).push(d);
  logActivity(`Corporate book: ${d.type} "${d.title}" recorded (${d.votesFor}-${d.votesAgainst})`); save();
  json(res,201,{ doc: d });
};
routes['POST /api/corporate/ra'] = async (req,res) => {
  const b = await body(req);
  ctx.db.registeredAgent = { states: [], renewals: [], notes: '', ...(ctx.db.registeredAgent||{}),
    states: b.states || (ctx.db.registeredAgent||{}).states || [], renewals: b.renewals || (ctx.db.registeredAgent||{}).renewals || [],
    notes: String(b.notes != null ? b.notes : (ctx.db.registeredAgent||{}).notes || '').slice(0,1000), updatedAt: new Date().toISOString() };
  save(); json(res,200,{ ok:true });
};

/* ================= DROPSHIP + VENDOR TERMS ================= */
routes['GET /api/dropship-orders'] = async (req,res) => json(res,200, ctx.db.dropshipOrders || []);
routes['POST /api/dropship-orders'] = async (req,res) => {
  const b = await body(req);
  if (!b.vendor || !b.customer || !b.item) return json(res,400,{ error:'vendor, customer, and item are required' });
  const o = { id: uid('ds'), vendor: String(b.vendor).slice(0,80), customer: String(b.customer).slice(0,80),
    item: String(b.item).slice(0,200), qty: Math.max(1, Number(b.qty||1)),
    costCents: Math.round(Number(b.cost||0) * 100), sellCents: Math.round(Number(b.sell||0) * 100),
    status: 'ordered', tracking: String(b.tracking||'').slice(0,60), notes: String(b.notes||'').slice(0,300),
    orderedAt: new Date().toISOString() };
  (ctx.db.dropshipOrders ||= []).push(o);
  notify('admin', 'Dropship order placed', `${o.qty}× ${o.item} — ${o.vendor} → ${o.customer}${o.costCents ? ' · cost $' + (o.costCents/100).toFixed(2) : ''}`);
  save(); json(res,201,{ order: o });
};
routes['PATCH /api/dropship-orders'] = async (req,res) => {
  const b = await body(req); const o = (ctx.db.dropshipOrders||[]).find(x => x.id === b.id);
  if (!o) return json(res,404,{ error:'Order not found' });
  if (b.status) o.status = String(b.status).slice(0,30);
  if (b.tracking != null) o.tracking = String(b.tracking).slice(0,60);
  save(); json(res,200,{ order: o });
};
routes['POST /api/vendors/terms'] = async (req,res) => {
  const b = await body(req); const v = (ctx.db.vendors||[]).find(x => x.id === b.id || x.name === b.name);
  if (!v) return json(res,404,{ error:'Vendor not found' });
  v.terms = { netDays: Math.max(0, Number(b.netDays||0)), discountPct: Math.max(0, Math.min(100, Number(b.discountPct||0))),
    discountDays: Math.max(0, Number(b.discountDays||0)), corporateAccount: String(b.corporateAccount||'').slice(0,60),
    contactEmail: String(b.contactEmail||'').slice(0,120), negotiatedAt: new Date().toISOString() };
  logActivity(`Vendor terms updated: ${v.name} — net ${v.terms.netDays}${v.terms.discountPct ? ' with ' + v.terms.discountPct + '%/' + v.terms.discountDays + 'd discount' : ''}`);
  save(); json(res,200,{ vendor: v });
};


};
