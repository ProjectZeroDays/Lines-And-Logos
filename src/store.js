/* store — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const log = require('../lib/logger');

module.exports = function (ctx) {
const { DB_FILE, ROOT, seed } = ctx;
ctx.load = load;   // hoisted: visible to modules loaded later
ctx.save = save;   // hoisted: visible to modules loaded later
ctx.json = json;   // hoisted: visible to modules loaded later
ctx.body = body;   // hoisted: visible to modules loaded later
ctx.auth = auth;   // hoisted: visible to modules loaded later
ctx.issueStaffToken = issueStaffToken;   // hoisted: visible to modules loaded later
ctx.gate = gate;   // hoisted: visible to modules loaded later
ctx.acctName = acctName;   // hoisted: visible to modules loaded later
ctx.empName = empName;   // hoisted: visible to modules loaded later
ctx.logActivity = logActivity;   // hoisted: visible to modules loaded later
ctx.backupDb = backupDb;   // hoisted: visible to modules loaded later
/* hoisted here (used while modules load) */
function backupDb(reason = 'manual'){
  try {
    const dir = path.join(ROOT, 'data', 'backups');   // local const: this runs at module load — module-level const would be in TDZ
    fs.mkdirSync(dir, { recursive: true });
    const name = 'db-' + new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19) + '.json';
    fs.copyFileSync(DB_FILE, path.join(dir, name));
    const files = fs.readdirSync(dir).filter(f => f.startsWith('db-')).sort();
    for (const old of files.slice(0, -10)) fs.unlinkSync(path.join(dir, old));   // keep last 10
    return name;
  } catch (e) { log.error('backup failed', { error: e.message }); return null; }
}
/* ================= persistence ================= */
const DB_VERSION = 4;
ctx.db = undefined;
function load(){
  try {
    ctx.db = JSON.parse(fs.readFileSync(DB_FILE,'utf8'));
    /* login performs the plaintext→scrypt upgrade (only login has the plaintext); no boot migration */
    backupDb('boot');
    const fresh = seed();                       // merge: keep live data, add any new collections
    for (const k of Object.keys(fresh)) if (ctx.db[k] === undefined) ctx.db[k] = fresh[k];
  // migrate: contractor users need an employeeId for clock/payroll
  (ctx.db.users||[]).filter(u => u.role === 'contractor' && !u.employeeId).forEach((u, i) => {
    const emp = (ctx.db.employees||[])[i]; if (emp) u.employeeId = emp.id;
  });
    for (const sect of Object.keys(fresh.settings)) {                        // deep-merge new settings sections (objects only)
      const fv = fresh.settings[sect];
      const cv = ctx.db.settings[sect];
      if (fv && typeof fv === 'object' && !Array.isArray(fv))
        ctx.db.settings[sect] = Object.assign({}, fv, (cv && typeof cv === 'object' && !Array.isArray(cv)) ? cv : {});
      else if (cv === undefined || typeof cv !== typeof fv) ctx.db.settings[sect] = fv;   // self-heal scalars corrupted into objects (or vice versa)
    }
    ctx.db._v = DB_VERSION; save();
  } catch (e) {
    /* never silently overwrite an existing-but-unreadable db: set it aside first */
    if (fs.existsSync(DB_FILE)) {
      const aside = DB_FILE + '.corrupt-' + Date.now();
      try { fs.renameSync(DB_FILE, aside); log.error('unreadable db.json moved aside — restore from data/backups if needed', { aside, error: e.message }); } catch {}
    }
    ctx.db = seed(); ctx.db._v = DB_VERSION; save();
  }
}
function save(){
  fs.mkdirSync(path.dirname(DB_FILE), {recursive:true});
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(ctx.db,null,2));
  fs.renameSync(tmp, DB_FILE);   // atomic replace: a crash never leaves a torn file
}
load();

/* ================= helpers ================= */
function json(res, code, body){ res.writeHead(code, {'Content-Type':'application/json'}); res.end(JSON.stringify(body)); }
function body(req, maxBytes = 10 * 1024 * 1024){
  return new Promise(resolve => {
    let s = '', size = 0, tooLarge = false;
    req.on('data', c => {
      size += c.length;
      if (size > maxBytes) { tooLarge = true; s = ''; }
      else if (!tooLarge) s += c;
    });
    req.on('end', () => {
      if (tooLarge) return resolve({ __tooLarge: true });
      try { resolve(JSON.parse(s || '{}')); } catch { resolve({}); }
    });
  });
}
const SESSION_MS = Math.max(1, Number(process.env.LL_SESSION_DAYS) || 30) * 864e5;
function auth(req){
  const h = req.headers.authorization || ''; const tok = h.replace(/^Bearer\s+/i, '');
  if (!tok) return null;
  const u = ctx.db.users.find(u => u.token === tok);
  if (!u) return null;
  if (!u.tokenAt) u.tokenAt = Date.now();                      // legacy tokens start their TTL on first use
  return Date.now() - u.tokenAt > SESSION_MS ? null : u;       // expired: user must log in again
}
/* issue (or rotate, if expired) the staff session token at login */
function issueStaffToken(u){
  if (!u.token || !u.tokenAt || Date.now() - u.tokenAt > SESSION_MS){ u.token = crypto.randomBytes(24).toString('hex'); u.tokenAt = Date.now(); save(); }
  return u.token;
}
/* API-level role gate — mirrors the front-end nav. owner/admin pass all;
   exec = owner/admin only; office = desk staff; staff = desk+field. */
const STAFF = ['owner','admin','manager','staff'];
ctx.STAFF = STAFF;
const FIELD = ['owner','admin','manager','staff','contractor','tech','crew'];
ctx.FIELD = FIELD;
function gate(req, res, roles){
  const u = auth(req);
  if (!u){ json(res, 401, { error: 'Login required' }); return null; }
  const r = u.role || 'staff';
  if (r === 'owner' || r === 'admin') return u;
  if (!(roles || STAFF).includes(r)){ json(res, 403, { error: 'Insufficient access' }); return null; }
  return u;
}
function acctName(id){ const a=ctx.db.accounts.find(a=>a.id===id); return a?a.name:'—'; }
function empName(id){ const e=ctx.db.employees.find(e=>e.id===id); return e?e.name:'—'; }
function logActivity(msg){ ctx.db.activity.push({ t: new Date().toISOString(), msg }); }


};
