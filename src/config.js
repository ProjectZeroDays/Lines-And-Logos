/* config — split from server.js; cross-module state is shared through `ctx` (see server.js). */


module.exports = function (ctx) {
ctx.hash = hash;   // hoisted: visible to modules loaded later
ctx.scryptHash = scryptHash;   // hoisted: visible to modules loaded later
ctx.verifyPassword = verifyPassword;   // hoisted: visible to modules loaded later
/**
 * Lines & Logos — Business OS (standalone server, v2)
 * Zero-dependency Node.js backend mirroring the GitHub Business OS API surface:
 *   auth · stats · leads · accounts · contacts · quotes · jobs · schedule
 *   time-entries · checklists · invoices · expenses · revenue · employees
 *   applicants (apply/approve/reject) · candidates · vendors · purchase-orders
 *   content · campaigns · tickets · feedback · wiki · policies · approvals
 *   notifications · settings · agents (9) · cron/daily · cron/weekly · portal
 *
 * Run:  node server.js   →  http://localhost:3001
 * Data persists to data/db.json (seeded on first run from repo sample data).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const log = require('../lib/logger');
const httpLib = require('../lib/http');
const { applyCors, applyHsts } = httpLib;
ctx.applyHsts = applyHsts;
ctx.applyCors = applyCors;

/* .env loader — zero-dep. Real environment variables always win over the file;
   .env is git-ignored and never written to db.json or any API response. */
try {
  for (const line of fs.readFileSync(path.join(path.resolve(__dirname, '..'), '.env'), 'utf8').split('\n')) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}

const PORT = process.env.PORT || 3001;
ctx.PORT = PORT;
const ROOT = path.resolve(__dirname, '..');
ctx.ROOT = ROOT;
const DB_FILE = path.join(ROOT, 'data', 'db.json');
ctx.DB_FILE = DB_FILE;
const CRON_SECRET = process.env.CRON_SECRET || '';
ctx.CRON_SECRET = CRON_SECRET;
if (!CRON_SECRET) log.warn('WARNING: CRON_SECRET is not set — /api/cron/daily and /api/cron/weekly are callable by anyone. Set CRON_SECRET in .env to restrict them.');
const uid = (p) => p + crypto.randomBytes(4).toString('hex');
ctx.uid = uid;
function hash(s){ return crypto.createHash('sha256').update(s).digest('hex'); }
/* Phase 3 — salted scrypt password hashing (Node built-in, zero deps) */
function scryptHash(password){ const salt = crypto.randomBytes(16).toString('hex'); return 'scrypt:' + salt + ':' + crypto.scryptSync(String(password), salt, 64).toString('hex'); }
function scryptVerify(password, stored){
  const parts = String(stored).split(':');
  if (parts[0] !== 'scrypt' || parts.length !== 3) return false;
  const test = crypto.scryptSync(String(password), parts[1], 64);
  const ref = Buffer.from(parts[2], 'hex');
  return test.length === ref.length && crypto.timingSafeEqual(test, ref);
}
function verifyPassword(password, stored){
  return String(stored).startsWith('scrypt:') ? scryptVerify(password, stored) : hash(password) === stored;
}
const loginBuckets = new Map();
ctx.loginBuckets = loginBuckets;   // per-IP login throttle
function migratePasswords(){
  let changed = false;
  for (const u of ctx.db.users || []){
    if (u.pass && !String(u.pass).startsWith('scrypt:')){ u.pass = scryptHash(u.pass); changed = true; }
  }
  if (changed){ ctx.save(); ctx.logActivity('Security: passwords migrated to salted scrypt hashing'); }
}

/* onboarding step templates (employee + client) */
const EMP_STEPS = [
  { key:'offer',  label:'Offer letter signed' },
  { key:'w9',     label:'W-9 collected' },
  { key:'i9',     label:'ID / I-9 verification' },
  { key:'safety', label:'Safety & PPE training' },
  { key:'gear',   label:'Tools & gear issued' },
  { key:'portal', label:'Crew portal account activated' },
  { key:'shadow', label:'First job shadow scheduled' },
];
ctx.EMP_STEPS = EMP_STEPS;
const CLIENT_STEPS = [
  { key:'kickoff',     label:'Kickoff call completed' },
  { key:'contract',    label:'Contract / MSA signed' },
  { key:'deposit',     label:'Deposit invoice sent' },
  { key:'walkthrough', label:'Site walkthrough & measurements' },
  { key:'portal',      label:'Client portal access granted' },
  { key:'welcome',     label:'Welcome packet delivered' },
];
ctx.CLIENT_STEPS = CLIENT_STEPS;
const freshSteps = (tpl) => tpl.map(s => ({ ...s, done:false }));
ctx.freshSteps = freshSteps;
const withProgress = (o) => { const t=(o.steps||[]).length, dn=(o.steps||[]).filter(s=>s.done).length; return { ...o, progress: t ? Math.round(dn/t*100) : 0, stepsDone: dn, stepsTotal: t }; };
ctx.withProgress = withProgress;


};
