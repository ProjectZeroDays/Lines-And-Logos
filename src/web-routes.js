/* web-routes — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const twilio = require('../lib/twilio');
const { redact, stripWritable } = require('../lib/redact');
const httpLib = require('../lib/http');
const { createLimiter, clientIp } = require('../lib/ratelimit');
const loginLimiter = createLimiter({ windowMs: 300000, max: 6 });

module.exports = function (ctx) {
const { ROOT, STAFF, acctName, addInquiry, affByCode, affPct, agentDiscover, agentRun, agents, analyzeInquiry, analyzeText, auditInventory, auth, body, buildQuote, calendarEvents, collRoutes, consumeMaterials, creditAffiliate, daysOverdue, empName, gate, hash, invPaid, issueStaffToken, json, logActivity, notify, notifyAffiliate, pushToRole, respondInquiry, routes, save, scryptHash, sendEmail, sendHirePackage, serviceBrain, uid, verifyPassword } = ctx;
ctx.serveStatic = serveStatic;   // hoisted: visible to modules loaded later
ctx.sendSms = sendSms;   // hoisted: visible to modules loaded later
ctx.readRaw = readRaw;   // hoisted: visible to modules loaded later
ctx.parseMultipart = parseMultipart;   // hoisted: visible to modules loaded later
ctx.careerReminders = careerReminders;   // hoisted: visible to modules loaded later
/* ================= static ================= */
const MIME = httpLib.MIME;
function serveStatic(req, res, p){
  /* public files only: see lib/http.js. data/ is reachable solely for approved gallery photos;
     everything else (db.json, backups, resumes, chat attachments) goes through authenticated API routes. */
  httpLib.serveStatic(req, res, p, {
    root: ROOT,
    galleryAllows: rel => (ctx.db.gallery || []).some(g => g.status === 'approved' && g.url === rel),
    notFound: r => json(r, 404, { error: 'Not found' }),
    forbidden: r => json(r, 403, { error: 'Forbidden' }),
  });
}

/* generic collection routes factory */


/* ================= routes ================= */
Object.assign(routes, {
  'GET /api/ready': async (req,res) => {
    let writable = true;
    try { fs.accessSync(path.dirname(ctx.DB_FILE), fs.constants.W_OK); } catch { writable = false; }
    const ok = !!ctx.db && writable;
    json(res, ok ? 200 : 503, { ok, db: !!ctx.db, dataDirWritable: writable });
  },
  'GET /api/metrics': async (req,res) => {
    let dbBytes = 0; try { dbBytes = fs.statSync(ctx.DB_FILE).size; } catch {}
    json(res,200, require('../lib/metrics').snapshot({ db: { bytes: dbBytes, collections: Object.keys(ctx.db).length },
      integrations: { stripe: !!(ctx.stripeConfigured && ctx.stripeConfigured()), quickbooks: require('../lib/quickbooks').configured(), sms: require('../lib/twilio').configured() } }));
  },
  'GET /api/health': async (req,res) => json(res,200,{ ok:true, app:'Lines & Logos Business OS', version:2, time:new Date().toISOString() }),

  /* ---- first-run setup: the first person to open a fresh deployment creates the owner account, then it's locked ---- */
  'GET /api/setup/status': async (req,res) => json(res,200,{ setupRequired: !(ctx.db.users||[]).length }),
  'POST /api/setup/admin': async (req,res) => {
    if ((ctx.db.users||[]).length) return json(res,409,{ error:'Setup already complete — sign in instead.' });
    const b = await body(req);
    const name = String(b.name||'').trim().slice(0,80);
    const email = String(b.email||'').trim().toLowerCase().slice(0,120);
    if (name.length < 2) return json(res,400,{ error:'Your name is required.' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(res,400,{ error:'A valid email is required.' });
    if (String(b.password||'').length < 12) return json(res,400,{ error:'Password must be at least 12 characters.' });
    if (b.password !== b.confirm) return json(res,400,{ error:'Passwords do not match.' });
    const u = { id: uid('u'), name, email, role:'owner', pass: scryptHash(b.password), token: crypto.randomBytes(24).toString('hex') };
    ctx.db.users.push(u);
    logActivity('Owner account created via first-run setup'); save();
    json(res,201,{ token: issueStaffToken(u), user: { id:u.id, name:u.name, email:u.email, role:u.role } });
  },
  'POST /api/login': async (req,res) => {
    const { email, password } = await body(req);
    /* per-IP login throttle: 6 attempts / 5 minutes (bounded memory, see lib/ratelimit) */
    const rl = loginLimiter.hit(clientIp(req));
    if (!rl.allowed){ res.setHeader('Retry-After', String(rl.retryAfter)); return json(res,429,{ error:'Too many login attempts — try again in a few minutes.' }); }
    if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254 || password.length > 1024) return json(res,400,{ error:'Invalid credentials' });
    const u = ctx.db.users.find(x => x.email === email && verifyPassword(password, x.pass));
    if (!u) return json(res,401,{ error:'Invalid credentials' });
    if (!String(u.pass).startsWith('scrypt:')){ u.pass = scryptHash(password); save(); }  // opportunistic upgrade
    json(res,200,{ token:issueStaffToken(u), user:{ id:u.id, name:u.name, email:u.email, role:u.role } });
  },
  'GET /api/me': async (req,res) => { const u = auth(req); if (!u) return json(res,401,{error:'Unauthorized'}); json(res,200,{ id:u.id, name:u.name, email:u.email, role:u.role }); },

  'GET /api/stats': async (req,res) => json(res,200,{
    pipeline: ctx.db.jobs.filter(j => j.status !== 'complete').reduce((s,j) => s + j.value, 0),
    invoiced: ctx.db.invoices.reduce((s,i) => s + i.amount, 0),
    outstanding: ctx.db.invoices.filter(i => i.status !== 'paid').reduce((s,i) => s + i.amount, 0),
    collected: ctx.db.invoices.filter(i => i.status === 'paid').reduce((s,i) => s + i.amount, 0),
    expensesTotal: ctx.db.expenses.reduce((s,x) => s + x.amount, 0),
    overdueCount: ctx.db.invoices.filter(i => i.status === 'overdue').length,
    hotLeads: ctx.db.leads.filter(l => l.tier === 'hot').length,
    activeJobs: ctx.db.jobs.filter(j => j.status === 'in-progress').length,
    openQuotes: ctx.db.quotes.filter(q => q.status === 'sent').length,
    pendingApprovals: ctx.db.approvals.filter(a => a.status === 'pending').length,
    openTickets: ctx.db.tickets.filter(t => t.status !== 'resolved').length,
    crew: ctx.db.employees.length,
    accounts: ctx.db.accounts.length,
  }),

  'GET /api/activity': async (req,res) => json(res,200, ctx.db.activity.slice(-80).reverse()),
});

/* ---- sales ---- */
collRoutes(routes, 'leads', { prefix:'l', defaults:{ stage:'new' },
  onCreate(l){ const r = agents.scoreLead(l); Object.assign(l, r); logActivity(`Lead Score Agent scored ${l.name||l.company} ${r.score} (${r.tier})`); } });
collRoutes(routes, 'accounts', { prefix:'a', resolve: a => ({ ...a, ...(()=>{const h=agents.health(a);return {health:h.level, healthNotes:h.notes}})() }) });
collRoutes(routes, 'contacts', { prefix:'c', resolve: c => ({ ...c, account: acctName(c.accountId) }) });
collRoutes(routes, 'quotes', { prefix:'q', defaults:{ status:'draft', sent:null },
  onCreate(q){ q.number = 'Q-2026-' + String(ctx.db.quotes.length + 1).padStart(3,'0'); },
  resolve: q => ({ ...q, account: acctName(q.accountId) }) });
routes['POST /api/quotes/convert'] = async (req,res,id) => {
  const q = ctx.db.quotes.find(q => q.id === id); if (!q) return json(res,404,{error:'Quote not found'});
  q.status = 'accepted';
  const job = { id: uid('j'), title: q.title, accountId: q.accountId, status: 'quoted', crew: null, value: q.amount, due: new Date(Date.now()+30*864e5).toISOString().slice(0,10), progress: 0, notes: `Converted from ${q.number}` };
  const qacct = ctx.db.accounts.find(a => a.id === q.accountId);
  if (q.affiliateCode || (qacct && qacct.affiliateCode)) job.affiliateCode = q.affiliateCode || qacct.affiliateCode;
  ctx.db.jobs.push(job); logActivity(`Quote ${q.number} accepted → job created: ${job.title}`); save();
  json(res,201,{ quote:q, job });
};

/* ---- operations ---- */
collRoutes(routes, 'jobs', { prefix:'j', defaults:{ status:'lead', crew:null, progress:0 },
  resolve: j => ({ ...j, account: acctName(j.accountId) }) });
routes['POST /api/jobs/dispatch'] = async (req,res,id) => {
  const j = ctx.db.jobs.find(j => j.id === id); if (!j) return json(res,404,{error:'Job not found'});
  const r = agents.dispatch(j);
  if (r.match) { j.crew = r.match.name; j.status = j.status === 'lead' ? 'quoted' : j.status; logActivity(`Job Dispatch Agent matched ${r.match.name} to ${j.title}`); save();
    pushToRole('contractor', 'New job assigned', `${j.title} — due ${j.due || 'TBD'}. Open your crew portal for details.`, '/portal.html').catch(() => {}); }
  json(res,200,{ job:j, ...r });
};
routes['POST /api/jobs/status-update'] = async (req,res,id) => {
  const j = ctx.db.jobs.find(j => j.id === id); if (!j) return json(res,404,{error:'Job not found'});
  const email = agents.jobStatusEmail(j);
  ctx.db.notifications.push({ id: uid('n'), channel:'email', to: acctName(j.accountId), subject: email.subject, status:'sent', sentAt:new Date().toISOString(), preview: email.body.slice(0,120) + '…' });
  logActivity(`Job Status Update Agent drafted progress email for ${j.title}`); save();
  json(res,200,email);
};
collRoutes(routes, 'timeEntries', { prefix:'t', resolve: t => ({ ...t, job:(ctx.db.jobs.find(j=>j.id===t.jobId)||{}).title||'—', employee:empName(t.employeeId) }) });
routes['GET /api/time-entries'] = routes['GET /api/timeEntries'];   // repo-style kebab-case alias
routes['POST /api/time-entries'] = routes['POST /api/timeEntries'];
collRoutes(routes, 'checklists', { prefix:'k' });
routes['POST /api/checklists/run'] = async (req,res,id) => {
  const k = ctx.db.checklists.find(k => k.id === id); if (!k) return json(res,404,{error:'Checklist not found'});
  const b = await body(req);
  const run = { id: uid('kr'), checklistId: id, jobId: b.jobId || null, employeeId: b.employeeId || null, date: new Date().toISOString().slice(0,10), completed: b.completed || k.items.map(()=>true) };
  ctx.db.checklistRuns.push(run); logActivity(`Checklist run logged: ${k.name}`); save(); json(res,201,run);
};
collRoutes(routes, 'checklistRuns', { prefix:'kr', resolve: r => ({ ...r, checklist:(ctx.db.checklists.find(k=>k.id===r.checklistId)||{}).name||'—', job:(ctx.db.jobs.find(j=>j.id===r.jobId)||{}).title||'—', employee:empName(r.employeeId) }) });

/* ---- finance ---- */
collRoutes(routes, 'invoices', { prefix:'i', defaults:{ status:'draft', reminders:0 },
  onCreate(i){ i.number = 'L&L-2026-' + String(ctx.db.invoices.length + 1).padStart(3,'0'); i.issued = new Date().toISOString().slice(0,10); i.dueDate = new Date(Date.now() + (ctx.db.settings.invoiceTermsDays||30)*864e5).toISOString().slice(0,10); },
  resolve: i => ({ ...i, account: acctName(i.accountId), daysOverdue: i.status==='overdue' ? daysOverdue(i) : 0, paidAmount: invPaid(i.id), balance: i.amount - invPaid(i.id) }) });
routes['POST /api/invoices/remind'] = async (req,res,id) => {
  const i = ctx.db.invoices.find(i => i.id === id); if (!i) return json(res,404,{error:'Invoice not found'});
  const r = agents.reminder(i);
  i.reminders = (i.reminders||0) + 1; i.lastReminderTone = r.tone;
  ctx.db.notifications.push({ id: uid('n'), channel:'email', to: acctName(i.accountId), subject: r.subject, status:'sent', sentAt:new Date().toISOString(), preview: r.body.slice(0,120) + '…' });
  logActivity(`Invoice Reminder Agent sent ${r.tone} reminder for ${i.number}`); save();
  json(res,200,{ invoice:i, ...r });
};
collRoutes(routes, 'expenses', { prefix:'x' });
collRoutes(routes, 'revenue', { prefix:'r' });

/* payments — partial-payment tracking; auto-marks invoices paid */
routes['GET /api/payments'] = async (req,res) =>
  json(res,200, ctx.db.payments.map(p => ({ ...p, invoice:(ctx.db.invoices.find(i=>i.id===p.invoiceId)||{}).number||'—' })));
routes['POST /api/payments'] = async (req,res) => {
  const b = await body(req);
  const p = { id: uid('pay'), date: new Date().toISOString().slice(0,10), method:'ACH', note:'', ...b };
  ctx.db.payments.push(p);
  const inv = ctx.db.invoices.find(i => i.id === p.invoiceId);
  if (inv) {
    inv.paidDate = p.date;
    const paid = invPaid(p.invoiceId);
    if (paid >= inv.amount) { inv.status = 'paid'; logActivity(`Invoice ${inv.number} paid in full ($${paid.toLocaleString()})`); creditAffiliate({ invoice: inv }); }
    else { if (inv.status !== 'sent') inv.status = 'sent'; logActivity(`Partial payment on ${inv.number}: $${paid.toLocaleString()} of $${inv.amount.toLocaleString()}`); }
  }
  save(); json(res,201,{ ...p, invoice: inv ? inv.number : '—' });
};

/* tasks — throughput tracking for reports & daily ops */
collRoutes(routes, 'tasks', { prefix:'ts', defaults:{ done:false } });

/* reports — /reports page data: pipeline, revenue vs target, task throughput */
routes['GET /api/reports'] = async (req,res) => {
  const exp = ctx.db.expenses.reduce((s,x) => s + x.amount, 0);
  const revenueTotal = ctx.db.revenue.reduce((s,r) => s + r.amount, 0)
    + ctx.db.invoices.filter(i => i.status === 'paid').reduce((s,i) => s + i.amount, 0);
  const target = (ctx.db.settings.sales && ctx.db.settings.sales.revenueTarget) || 400000;
  json(res,200,{
    pipelineValue: ctx.db.jobs.filter(j => j.status !== 'complete').reduce((s,j) => s + j.value, 0),
    quotesOut: ctx.db.quotes.filter(q => q.status === 'sent').reduce((s,q) => s + q.amount, 0),
    revenueTotal, revenueTarget: target, pctOfTarget: Math.round(revenueTotal / target * 100),
    expensesTotal: exp, grossMargin: revenueTotal - exp,
    taskThroughput: { total: ctx.db.tasks.length, done: ctx.db.tasks.filter(t => t.done).length },
    hoursThisWeek: ctx.db.timeEntries.filter(t => new Date(t.date) > new Date(Date.now() - 7*864e5)).reduce((s,t) => s + t.hours, 0),
    invoiceAging: {
      current: ctx.db.invoices.filter(i => i.status === 'sent').reduce((s,i) => s + i.amount, 0),
      overdue: ctx.db.invoices.filter(i => i.status === 'overdue').reduce((s,i) => s + i.amount, 0),
      paid: ctx.db.invoices.filter(i => i.status === 'paid').reduce((s,i) => s + i.amount, 0),
    },
  });
};

/* ============ OUTBOUND SALES AGENT + SETTINGS ============ */
routes['GET /api/settings'] = async (req,res) => json(res,200, redact(ctx.db.settings));
routes['PUT /api/settings'] = async (req,res) => {
  const b = await body(req);
  const deep = (t,src)=>{ for (const k of Object.keys(src)){ if (src[k] && typeof src[k]==='object' && !Array.isArray(src[k]) && t[k]) deep(t[k],src[k]); else t[k]=src[k]; } };
  deep(ctx.db.settings, stripWritable(b)); save(); logActivity('Dashboard settings updated');
  json(res,200, redact(ctx.db.settings));
};
routes['GET /api/emails'] = async (req,res) => json(res,200, ctx.db.emails.slice(-100).reverse());
routes['GET /api/messages'] = async (req,res) => json(res,200, ctx.db.messages.slice(-100).reverse());
routes['GET /api/contracts'] = async (req,res) =>
  json(res,200, ctx.db.contracts.map(c => ({ ...c, lead:(ctx.db.leads.find(l=>l.id===c.leadId)||{}).company||'—' })));
routes['POST /api/agent/discover'] = async (req,res) => { const made=agentDiscover(); json(res,201,{ discovered: made.length, leads: made }); };
routes['POST /api/agent/run'] = async (req,res) => json(res,200, agentRun());
routes['GET /api/reminders'] = async (req,res) => json(res,200, ctx.db.reminders);

/* ============ INQUIRIES + AI CHAT ============ */
routes['POST /api/inquiries'] = async (req,res) => {                       // public — site/contact form
  const b = await body(req); if (!b.message || !b.name) return json(res,400,{error:'Name and message required'});
  const iq = { id: uid('iq'), source: b.source || 'site', status: 'new', reply: '', ...b, createdAt: new Date().toISOString() };
  ctx.db.inquiries.unshift(iq);
  notify(ctx.db.settings.quotes.approvalEmail, `New inquiry from ${b.name} (${iq.source})`, (b.message||'').slice(0,140));
  logActivity(`New ${iq.source} inquiry from ${b.name}`);
  save(); json(res,201,{ id: iq.id, ok: true });
};
routes['GET /api/inquiries'] = async (req,res) => json(res,200, ctx.db.inquiries);
routes['POST /api/agent/inquiries/analyze'] = async (req,res) => {
  const fresh = ctx.db.inquiries.filter(i => i.status === 'new'); fresh.forEach(analyzeInquiry);
  save(); json(res,200,{ analyzed: fresh.length, inquiries: ctx.db.inquiries });
};
routes['POST /api/agent/inquiries/respond'] = async (req,res) => {          // body {id?} — one or all analyzed
  const b = await body(req);
  const targets = b.id ? ctx.db.inquiries.filter(i => i.id === b.id) : ctx.db.inquiries.filter(i => i.status === 'analyzed');
  await Promise.all(targets.map(respondInquiry)); save();
  json(res,200,{ responded: targets.length });
};
routes['POST /api/chat'] = async (req,res) => {                             // public — customer-service agent
  const b = await body(req);
  let chat = ctx.db.chats.find(c => c.session === b.session);
  if (!chat){ chat = { id: uid('ch'), session: b.session || uid('sess'), messages: [] }; ctx.db.chats.unshift(chat); }
  chat.messages.push({ from: 'customer', text: b.message, at: new Date().toISOString() });
  const a = serviceBrain(b.message);
  const reply = { from: 'agent', text: (a && a.reply && a.service && a.service !== 'unknown') ? a.reply : ctx.publicBrain(b.message), at: new Date().toISOString() };   // reconcile: internal concierge defers to the shared public brain when it has no match
  chat.messages.push(reply);
  logActivity(`AI chat (${chat.session.slice(0,8)}): customer asked — agent replied (${a.service})`);
  save(); json(res,200,{ reply: reply.text, session: chat.session, thread: chat.messages.slice(-20) });
};
routes['GET /api/chats'] = async (req,res) => json(res,200, ctx.db.chats);

/* ============ CALENDAR ============ */
routes['GET /api/calendar'] = async (req,res) => {
  const { from, to } = await body(req).catch(()=>({})) || {};
  json(res,200, ctx.db.events.slice().sort((a,b) => (a.at||'').localeCompare(b.at||'')));
};
routes['POST /api/events'] = async (req,res) => {                           // manual event (walkthroughs etc.)
  const b = await body(req);
  const ev = { id: uid('ev'), meta: {}, ...b }; ctx.db.events.push(ev);
  logActivity(`Calendar event added: ${ev.title}`); save(); json(res,201,ev);
};
routes['PATCH /api/events/:id'] = async (req,res, id) => {
  const ev = ctx.db.events.find(e => e.id === id); if (!ev) return json(res,404,{error:'Not found'});
  Object.assign(ev, await body(req)); save(); json(res,200,ev);
};

/* ============ REVIEWS ============ */
routes['GET /api/reviews'] = async (req,res) => {                          // public — approved only (for the site)
  const u = auth(req);
  json(res,200, u ? ctx.db.reviews : ctx.db.reviews.filter(r => r.status === 'approved'));
};
routes['POST /api/admin/reviews/:id/approve'] = async (req,res, id) => {
  const r = ctx.db.reviews.find(r => r.id === id); if (!r) return json(res,404,{error:'Not found'});
  r.status = 'approved'; r.approvedAt = new Date().toISOString();
  logActivity(`Review by ${r.author} approved for the website`); save(); json(res,200,r);
};
routes['POST /api/admin/reviews/:id/reject'] = async (req,res, id) => {
  const r = ctx.db.reviews.find(r => r.id === id); if (!r) return json(res,404,{error:'Not found'});
  r.status = 'rejected'; save(); json(res,200,r);
};

/* ============ GALLERY (AI-curated job photos) ============ */
routes['POST /api/agent/gallery/curate'] = async (req,res) => {              // AI approves shots from signed jobs
  const signedJobIds = new Set(ctx.db.jobs.map(j => j.id));                    // jobs exist ⇒ contracts/jobs approved
  let approved = 0;
  for (const g of ctx.db.gallery.filter(g => g.status === 'pending')){
    if (signedJobIds.has(g.jobId) || g.approval === 'signed'){ g.status = 'approved'; g.curatedBy = 'AI Agent'; approved++; }
  }
  logActivity(`Gallery AI Agent curated ${approved} image(s) — now live on the site`);
  save(); json(res,200,{ curated: approved, gallery: ctx.db.gallery });
};
routes['POST /api/admin/gallery/:id/approve'] = async (req,res, id) => {
  const g = ctx.db.gallery.find(g => g.id === id); if (!g) return json(res,404,{error:'Not found'});
  g.status = 'approved'; g.approvedBy = 'admin'; g.approvedAt = new Date().toISOString();
  logActivity(`Gallery item approved by admin: ${g.caption}`); save(); json(res,200,g);
};
routes['POST /api/admin/gallery/:id/reject'] = async (req,res, id) => {
  const g = ctx.db.gallery.find(g => g.id === id); if (!g) return json(res,404,{error:'Not found'});
  g.status = 'rejected'; save(); json(res,200,g);
};

/* ============ INQUIRIES / CS CHAT / REVIEWS / GALLERY / CALENDAR ============ */
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;
const bounded = (v, n) => (typeof v === 'string' ? v : '').trim().slice(0, n);
routes['POST /api/inquiry'] = async (req,res) => {                     // public — contact form
  const b = await body(req);
  b.message = bounded(b.message, 5000); b.name = bounded(b.name, 120); b.email = bounded(b.email, 254);
  if (!b.message) return json(res,400,{error:'Message required'});
  if (b.email && !EMAIL_RE.test(b.email)) return json(res,400,{error:'Invalid email address'});
  const q = addInquiry('contact', b.name, b.email, b.message);
  notify(ctx.db.settings.quotes.approvalEmail, `New inquiry (${q.intent}) from ${q.name}`, q.message.slice(0,200), ['in-app','email']);
  json(res,201, q);
};
routes['GET /api/inquiries'] = async (req,res) => json(res,200, ctx.db.inquiries);
routes['GET /api/job-status'] = async (req,res) => {                   // public — customer portal lookup by email
  const email = ((req.url.split('?')[1]||'').match(/email=([^&]*)/) || [])[1];
  if (!email) return json(res,400,{error:'email required'});
  const lead = ctx.db.leads.find(l => (l.email||'') === decodeURIComponent(email));
  if (!lead) return json(res,404,{error:'No records for that email'});
  const acct = ctx.db.accounts.find(a => a.name === lead.company);
  const jobs = acct ? ctx.db.jobs.filter(j => j.accountId === acct.id).map(j => ({ title:j.title, status:j.status, due:j.due, crew:j.crew })) : [];
  const contracts = ctx.db.contracts.filter(c => c.leadId === lead.id).map(c => ({ title:c.title, status:c.status, signedAt:c.signedAt }));
  const quotes = ctx.db.quoteRequests.filter(q => (q.email||'') === decodeURIComponent(email)).map(q => ({ ref:q.ref, service:q.service, total:q.total, status:q.status }));
  json(res,200,{ company: lead.company, stage: lead.stage, jobs, contracts, quotes });
};
routes['POST /api/agent/inquiries/respond'] = async (req,res) => {     // agent sends drafted reply
  const b = await body(req); const q = ctx.db.inquiries.find(x => x.id === b.id);
  if (!q) return json(res,404,{error:'Not found'});
  q.status = 'responded'; q.respondedAt = new Date().toISOString();
  if (q.email) sendEmail(q.email, 'Re: your Lines & Logos inquiry', b.reply || q.reply);
  logActivity(`Inquiry Agent responded to ${q.name} (${q.intent})`);
  save(); json(res,200, q);
};
routes['POST /api/chat'] = async (req,res) => {                        // public — CS agent chat
  const b = await body(req); if (!b.message) return json(res,400,{error:'Message required'});
  const a = analyzeText(b.message);
  const q = addInquiry('ai-chat', b.name || 'Chat visitor', b.email || '', b.message, { session: b.session || null });
  logActivity(`CS Agent answered chat (${q.intent})`);
  json(res,200,{ reply: a.reply, intent: a.intent, id: q.id });
};
routes['POST /api/review'] = async (req,res) => {                      // public — pending approval
  const b = await body(req);
  if (!b.name || !b.text || !b.rating) return json(res,400,{error:'Name, rating and text required'});
  const r = { id: uid('rv'), name: b.name, rating: Math.min(5, Math.max(1, +b.rating)), text: b.text,
    pics: b.pics || [], status: 'pending', createdAt: new Date().toISOString() };
  ctx.db.reviews.unshift(r); save();
  notify(ctx.db.settings.quotes.approvalEmail, 'New review awaiting approval', `${b.name} left a ${r.rating}-star review.`, ['in-app']);
  json(res,201,{ ok:true, id: r.id });
};
routes['GET /api/reviews'] = async (req,res) => json(res,200, ctx.db.reviews.filter(r => r.status === 'approved'));
routes['GET /api/reviews/all'] = async (req,res) => json(res,200, ctx.db.reviews);
routes['POST /api/gallery'] = async (req,res) => {                     // upload job photo — pending AI/admin approval
  const b = await body(req); if (!b.url) return json(res,400,{error:'Image URL required'});
  const job = ctx.db.jobs.find(j => j.id === (b.jobId || b.job));
  const acct = job && ctx.db.accounts.find(a => a.id === job.accountId);
  if (acct && acct.photoConsent === false) return json(res,403,{error:'This client has signed the Photo & Reference Opt-Out — their photos cannot be published'});
  const g = { id: uid('g'), url: b.url, caption: b.caption || '', job: b.job || '', status: 'pending', createdAt: new Date().toISOString() };
  ctx.db.gallery.unshift(g); save();
  notify(ctx.db.settings.quotes.approvalEmail, 'New gallery image awaiting approval', g.caption || g.url, ['in-app']);
  json(res,201,{ ok:true, id: g.id });
};
routes['GET /api/gallery'] = async (req,res) => json(res,200, ctx.db.gallery.filter(g => g.status === 'approved'));
routes['GET /api/gallery/all'] = async (req,res) => json(res,200, ctx.db.gallery);
routes['GET /api/calendar'] = async (req,res) => json(res,200, calendarEvents());
routes['POST /api/purchase-orders/shipping'] = async (req,res) => {    // shipping update → calendar + notification
  const b = await body(req); const po = ctx.db.purchaseOrders.find(p => p.id === b.id);
  if (!po) return json(res,404,{error:'PO not found'});
  po.status = b.status || po.status; po.shipEta = b.shipEta || po.shipEta;
  if (b.status === 'delivered') po.deliveredAt = new Date().toISOString();
  notify(ctx.db.settings.quotes.approvalEmail, `Shipping update: ${po.vendor||'PO '+po.id}`, `Status: ${po.status}${po.shipEta ? ' · ETA ' + po.shipEta : ''}`, ['in-app','email']);
  logActivity(`Shipping updated for PO ${po.id}: ${po.status} (ETA ${po.shipEta||'—'})`);
  save(); json(res,200, po);
};

/* ============ INVENTORY ============ */
routes['GET /api/inventory'] = async (req,res) => json(res,200, ctx.db.inventory);
routes['POST /api/inventory'] = async (req,res) => {
  const b = await body(req); if (!b.name) return json(res,400,{error:'Name required'});
  const item = { id: uid('inv'), unit:'ea', unitCost:0, stock:0, reorderPoint: ctx.db.settings.inventory.lowStockDefault, supplier:'', ...b };
  ctx.db.inventory.push(item); save(); json(res,201,item);
};
routes['POST /api/agent/inventory/audit'] = async (req,res) => json(res,200, auditInventory());
routes['POST /api/agent/inventory/consume'] = async (req,res) => {
  const b = await body(req); if (!b.service) return json(res,400,{error:'service required'});
  json(res,200,{ consumed: consumeMaterials(b.service, +b.sqft || 0, b.jobId || null) });
};
routes['GET /api/inventory/transactions'] = async (req,res) =>
  json(res,200, ctx.db.inventoryTx.slice(0,100).map(t => ({ ...t, item:(ctx.db.inventory.find(i=>i.id===t.itemId)||{}).name||'—' })));

/* ============ PASSKEYS + PASSWORD RESET ============ */
routes['POST /api/passkey/register'] = async (req,res) => {           // auth required — enroll a device passkey
  const u = auth(req); if (!u) return json(res,401,{error:'Unauthorized'});
  const b = await body(req);
  const key = crypto.randomBytes(32).toString('hex');
  u.passkeys = u.passkeys || [];
  u.passkeys.push({ id: uid('pk'), name: b.name || 'Device', keyHash: hash(key), createdAt: new Date().toISOString() });
  logActivity(`Passkey enrolled for ${u.email}`); save();
  json(res,201,{ id: u.passkeys[u.passkeys.length-1].id, key, name: b.name || 'Device' });
};
routes['POST /api/passkey/login'] = async (req,res) => {              // public — device-bound key check
  const b = await body(req);
  const u = ctx.db.users.find(u => u.email === b.email);
  const pk = u && (u.passkeys||[]).find(p => p.keyHash === hash(b.key||''));
  if (!pk) return json(res,401,{error:'Unknown passkey'});
  json(res,200,{ token: issueStaffToken(u), user:{ id:u.id, name:u.name, email:u.email, role:u.role }, passkey: pk.name });
};
routes['POST /api/forgot'] = async (req,res) => {                     // public — emails a reset link (never returned in the response)
  const b = await body(req);
  if (typeof b.email !== 'string' || b.email.length > 254) return json(res,400,{error:'Valid email required'});
  const u = ctx.db.users.find(u => u.email === b.email);
  if (!u) return json(res,200,{ ok:true, message:'If an account matches that email, reset instructions have been sent.' });  // neutral — no enumeration
  const token = crypto.randomBytes(24).toString('hex');
  ctx.db.passwordResets.push({ token, email: u.email, expires: Date.now() + 3600e3, used: false });
  const url = '/forgot.html?token=' + token;
  sendEmail(u.email, 'Reset your Lines & Logos password',
    `Hi ${u.name},\n\nUse this link within 1 hour to set a new password:\n\n${process.env.PUBLIC_URL||'http://localhost:3001'}${url}\n\nIf you didn't request this, ignore this email.\n— Lines & Logos`);
  logActivity(`Password reset issued for ${u.email}`);
  save(); json(res,200,{ ok:true, message:'If an account matches that email, reset instructions have been sent.' });  // never return the link: it would allow account takeover by email
};
routes['POST /api/reset'] = async (req,res) => {                      // public — consumes token
  const b = await body(req);
  if (typeof b.token !== 'string' || typeof b.password !== 'string' || b.password.length < 12 || b.password.length > 256)
    return json(res,400,{error:'Password must be 12–256 characters'});
  const r = ctx.db.passwordResets.find(r => r.token === b.token && !r.used && r.expires > Date.now());
  if (!r) return json(res,400,{error:'Reset link invalid or expired'});
  const u = ctx.db.users.find(u => u.email === r.email);
  u.pass = scryptHash(b.password); r.used = true; u.passkeys = [];          // rotate — kill enrolled passkeys
  logActivity(`Password reset completed for ${u.email}`);
  save(); json(res,200,{ ok:true });
};

/* public quote request — Pricing Agent builds the line-item quote instantly */
routes['POST /api/quote-request'] = async (req,res) => {
  const b = await body(req);
  for (const k of ['service','name','email','phone','facility','city','ref']) if (b[k] != null) b[k] = bounded(b[k], k==='email'?254:200);
  if (!b.service || !b.name) return json(res,400,{error:'Service and name required'});
  if (b.email && !EMAIL_RE.test(b.email)) return json(res,400,{error:'Invalid email address'});
  b.sqft = Math.min(Math.max(Number(b.sqft) || 0, 0), 5e6); b.miles = Math.min(Math.max(Number(b.miles) || 0, 0), 3000);
  const quote = buildQuote(b);
  const ref = 'Q' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const qr = { id: uid('qr'), ref, name: b.name, email: b.email || '', phone: b.phone || '',
    facility: b.facility || '', city: b.city || 'Memphis, TN', ...quote, status: 'sent', createdAt: new Date().toISOString() };
  /* affiliate referral tracking — ?ref=CODE links persist on the quote requester */
  const refAff = b.ref && affByCode(b.ref);
  if (refAff) {
    qr.affiliateCode = refAff.code; qr.referredBy = refAff.name;
    notify(ctx.db.settings.quotes.approvalEmail, `Affiliate referral quote — ${b.facility || b.name}`, `Came in via ${refAff.name} (code ${refAff.code}). Quote ${ref} · $${quote.grandTotal.toLocaleString()}.`, ['in-app']);
    notifyAffiliate(refAff, `Referral activity: ${b.facility || b.name}`, `They just requested an instant quote (${ref} — $${quote.grandTotal.toLocaleString()}). You earn ${affPct(refAff)}% when the first job completes.`);
    logActivity(`Quote ${ref} attributed to affiliate ${refAff.name} (${refAff.code})`);
  }
  ctx.db.quoteRequests.unshift(qr);
  // notify admin + auto-email the requester the full quote
  if (b.email) sendEmail(b.email, `Your Lines & Logos quote ${ref} — ${quote.service}`,
    `Hi ${b.name},\n\nHere is your instant, fixed-scope quote (ref ${ref}):\n\n` +
    quote.lineItems.map(li => `• ${li.label}: $${li.amount.toLocaleString()}`).join('\n') +
    `\n\nPre-tax total: $${quote.total.toLocaleString()}` +
    (quote.taxAmount ? `\nEstimated ${quote.taxStateName} sales tax (${quote.taxRate}%): $${quote.taxAmount.toLocaleString()}\nTotal due: $${quote.grandTotal.toLocaleString()}` : '') +
    `\nValid ${ctx.db.settings.quotes.validityDays} days. ${quote.taxDisclaimer || ''}\n\nBook a free walkthrough to lock it in: http://localhost:3001/quotes.html\n— Lines & Logos Pricing Agent`);
  notify(ctx.db.settings.quotes.approvalEmail, `New quote request ${ref} — ${b.facility || b.name}`,
    `${b.name} (${b.city}) requested a ${quote.service} quote for ${quote.sqft.toLocaleString()} sq ft, ${quote.miles} mi out. Total $${quote.grandTotal.toLocaleString()} incl. ${quote.taxRate}% ${quote.taxState} tax.`);
  logActivity(`Pricing Agent generated quote ${ref} for ${b.name}: $${quote.grandTotal.toLocaleString()} incl. tax (${quote.taxState} ${quote.taxRate}%)`);
  save(); json(res,201,{ ref, ...quote });
};
routes['GET /api/quote-requests'] = async (req,res) => json(res,200, ctx.db.quoteRequests);
routes['POST /api/agent/price'] = async (req,res) => json(res,200, buildQuote(await body(req)));

/* schedule — job calendar for crew allocation */
routes['GET /api/schedule'] = async (req,res) =>
  json(res,200, ctx.db.jobs.filter(j => j.status !== 'complete')
    .map(j => ({ id:j.id, title:j.title, account:acctName(j.accountId), due:j.due, status:j.status, crew:j.crew }))
    .sort((a,b) => a.due.localeCompare(b.due)));

/* ---- team & HR ---- */
collRoutes(routes, 'employees', { prefix:'e' });
/* ---- ATS helpers: resumes, consent comms, candidate booking, reminders ---- */
const UPLOADS_DIR = path.join(ROOT, 'data', 'uploads');
try { fs.mkdirSync(UPLOADS_DIR, { recursive: true }); } catch {}
function sendSms(to, text, sensitive){   // sensitive: one-time codes are sent but never stored
  const n = { id: uid('ntf'), channel: 'sms', to, text: sensitive ? '[one-time code — not stored]' : text, status: 'not-configured', at: new Date().toISOString() };
  ctx.db.notifications.push(n);
  if (!twilio.configured()) return n;
  n.status = 'queued';
  twilio.sendSms(to, text, n.id).then(r => { n.status = r.status || 'sent'; n.providerId = r.sid; save(); })
    .catch(e => { n.status = 'failed'; n.error = String(e.message).slice(0, 200); save(); });
  return n;
}
function appHistory(a, status, note){ (a.history ||= []).push({ status, at: new Date().toISOString(), note: String(note||'').slice(0,300) }); }
function sendCandidateComms(a, subject, text){
  if (a.consentEmail && a.email) sendEmail(a.email, subject, text);
  if (a.consentSms && a.phone) sendSms(a.phone, String(text).split('\n')[0].slice(0,160));
}
function readRaw(req, maxBytes = 8 * 1024 * 1024){
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > maxBytes){ reject(new Error('payload too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function parseMultipart(req, maxBytes){
  const buf = await readRaw(req, maxBytes);
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(req.headers['content-type'] || ''));
  if (!m) throw new Error('multipart boundary missing');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const fields = {}; let file = null; let start = 0;
  while (start < buf.length){
    const idx = buf.indexOf(boundary, start); if (idx < 0) break;
    const hdrEnd = buf.indexOf('\r\n\r\n', idx); if (hdrEnd < 0) break;
    const header = buf.slice(idx, hdrEnd).toString('latin1');
    const name = /name="([^"]+)"/.exec(header); if (!name){ break; }
    const filename = /filename="([^"]*)"/.exec(header);
    const next = buf.indexOf(boundary, hdrEnd + 4);
    const end = next > 0 ? next - 2 : buf.length - 2;
    const data = buf.slice(hdrEnd + 4, Math.max(hdrEnd + 4, end));
    if (filename && filename[1]) {
      file = { fieldName: name[1], filename: filename[1], contentType: (/Content-Type:\s*([^\r\n]+)/i.exec(header) || [])[1] || 'application/octet-stream', data };
    } else {
      fields[name[1]] = data.toString('utf8').replace(/\r\n$/, '');
    }
    if (next < 0) break;
    start = next;
  }
  return { fields, file };
}
function upcomingInterviewSlots(takenISOs = [], perDay = 2, days = 10){
  const slots = []; const now = Date.now();
  for (let d = 1; slots.length < days * perDay && d < 21; d++){
    const day = new Date(now + d * 86400000);
    const wd = day.getUTCDay(); if (wd === 0 || wd === 6) continue;
    const ymd = day.toISOString().slice(0, 10);
    for (const t of ['14:00', '18:00']){ // 9:00 AM / 1:00 PM America/Chicago
      const iso = new Date(ymd + 'T' + t + ':00.000Z').toISOString();
      if (new Date(iso).getTime() > now && !takenISOs.includes(iso)) slots.push(iso);
    }
  }
  return slots;
}
function careerReminders(){
  const soon = Date.now() + 24 * 3600 * 1000;
  for (const iv of ctx.db.interviews){
    if (iv.reminded || !iv.when || iv.status !== 'scheduled') continue;
    const t = new Date(iv.when).getTime();
    if (t > Date.now() && t <= soon){
      const a = ctx.db.applicants.find(x => x.id === iv.applicantId);
      if (a) sendCandidateComms(a, 'Reminder: your Lines & Logos interview is coming up',
        `Hi ${a.firstName},\n\nReminder: your ${a.position} interview is on ${new Date(iv.when).toLocaleString('en-US', { timeZone: 'America/Chicago' })} CT. Reply to reschedule.`);
      iv.reminded = true;
    }
  }
  save();
}
function seedCareersConfig(){
  ctx.db.settings.careers ||= { referralBonus: '$500 after the referred hire completes 90 days', schools: [
    { name: 'TCAT Memphis', city: 'Memphis, TN', program: 'Building Construction Technology' },
    { name: 'TCAT Ripley', city: 'Ripley, TN', program: 'Carpentry / Construction' },
    { name: 'TCAT Covington', city: 'Covington, TN', program: 'Industrial Maintenance' },
    { name: 'Moore Tech', city: 'Memphis, TN', program: 'Construction Technology' },
    { name: 'Mid-South Community College', city: 'West Memphis, AR', program: 'Skilled Trades Pathway' }
  ] };
}

routes['POST /api/apply'] = async (req,res) => {
  // JSON, or multipart with an optional validated resume upload.
  const ct = String(req.headers['content-type'] || '');
  let b = {}, resumeFile = null;
  if (ct.includes('multipart/form-data')) {
    try { const mp = await parseMultipart(req, 6 * 1024 * 1024); b = mp.fields; resumeFile = mp.file; }
    catch (e) { return json(res, 400, { error: 'Could not parse upload: ' + String(e.message || e) }); }
  } else {
    b = await body(req);
  }
  if (!b.firstName || !b.lastName) return json(res,400,{error:'First and last name are required.'});
  if (typeof b.firstName !== 'string' || typeof b.lastName !== 'string') return json(res,400,{error:'Invalid name.'});
  if (typeof b.email !== 'string' || !EMAIL_RE.test(b.email.trim())) return json(res,400,{error:'A valid email is required.'});
  b.email = b.email.trim();
  const truthy = (v) => v === true || v === 'true' || v === 'on' || v === '1';
  const rec = (s) => s >= 80 ? 'strong' : s >= 60 ? 'maybe' : 'weak';
  const s = agents.scoreApplicant(b);
  const app = { id: uid('ap'),
    firstName: String(b.firstName).slice(0,60), lastName: String(b.lastName).slice(0,60),
    email: String(b.email).slice(0,120), phone: String(b.phone||'').slice(0,30),
    city: String(b.city||'').slice(0,80), position: String(b.position||'General Labor').slice(0,60),
    experience: String(b.experience||0), skills: String(b.skills||'').slice(0,500),
    availability: b.availability === 'part-time' ? 'part-time' : 'full-time',
    coverLetter: String(b.coverLetter||'').slice(0,2000),
    hasTransport: truthy(b.hasTransport), hasInsurance: truthy(b.hasInsurance), canLift: truthy(b.canLift),
    consentEmail: truthy(b.consentEmail), consentSms: truthy(b.consentSms),
    token: crypto.randomBytes(12).toString('hex'),
    aiScore: s, recommendation: rec(s), status: 'new', history: [],
    applied: new Date().toISOString().slice(0,10), createdAt: new Date().toISOString() };
  if (resumeFile && resumeFile.data.length){
    const ALLOWED = { '.pdf':'application/pdf', '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.doc':'application/msword', '.txt':'text/plain' };
    const ext = path.extname(resumeFile.filename || '').toLowerCase();
    if (!ALLOWED[ext]) return json(res,400,{ error:'Resume must be a PDF, DOC, DOCX, or TXT file.' });
    if (resumeFile.data.length > 5 * 1024 * 1024) return json(res,400,{ error:'Resume exceeds the 5MB limit.' });
    const head = resumeFile.data.slice(0, 8).toString('latin1');
    const magicOk = head.startsWith('%PDF') || head.startsWith('PK') || head.startsWith('ÐÏ.') || ext === '.txt';
    if (!magicOk) return json(res,400,{ error:'Resume content does not match its extension.' });
    const rel = 'data/uploads/' + app.id + ext;
    fs.writeFileSync(path.join(ROOT, rel), resumeFile.data);
    app.resume = { file: rel, mime: ALLOWED[ext], size: resumeFile.data.length, originalName: String(resumeFile.filename||'resume').slice(0,120) };
  } else if (b.resumeText) {
    app.resumeText = String(b.resumeText).slice(0, 5000);
  }
  app.aiSummary = `Score ${s}/100 for ${app.position}. Experience: ${app.experience}y. Skills: ${app.skills || 'none listed'}. Transport: ${app.hasTransport ? 'yes' : 'no'}. Insurance: ${app.hasInsurance ? 'yes' : 'no'}. Lift 50lb: ${app.canLift ? 'yes' : 'no'}. Availability: ${app.availability}.`;
  app.history.push({ status: 'new', at: app.createdAt, note: 'Application received' });
  ctx.db.applicants.push(app);
  if (app.consentEmail && app.email) sendEmail(app.email, 'Your Lines & Logos application — received',
    `Hi ${app.firstName},\n\nThanks for applying for the ${app.position} role. Our screening agent scored your application ${s}/100 (${rec(s)} recommendation).\n\nBook your interview any time here: https://linesandlogosteam.com/careers.html?token=${app.token}#book\n\nWe respond within one business day.\n— Lines & Logos Hiring Team`);
  if (app.consentSms && app.phone) sendSms(app.phone, `Lines & Logos: application received (${app.position}). Book your interview: linesandlogosteam.com/careers.html?token=${app.token}#book`);
  logActivity(`Applicant Screening Agent scored ${app.firstName||''} ${app.lastName||''} ${s} (${app.recommendation})`);
  save();
  json(res,201,{ applicantId: app.id, aiScore: s, recommendation: app.recommendation,
    token: app.token, bookingUrl: `careers.html?token=${app.token}#book`, resumeUploaded: !!app.resume });
};
routes['GET /api/applicants'] = async (req,res) => json(res,200, ctx.db.applicants);
routes['POST /api/applicants/approve'] = async (req,res,id) => {
  const a = ctx.db.applicants.find(a => a.id === id); if (!a) return json(res,404,{error:'Applicant not found'});
  a.status = 'approved'; appHistory(a, 'approved', 'Approved — e-sign packet issued');
  const emp = { id: uid('e'), name: `${a.firstName} ${a.lastName}`, role: a.position, type: '1099', w9Signed: false, rating: 4.0, skills: (a.skills||'').split(/,\s*/), availability: a.availability || 'part-time' };
  ctx.db.employees.push(emp);
  const token = crypto.randomBytes(16).toString('hex');
  ctx.db.portals.push({ token, name: emp.name, docs: ['W-9','1099 Acknowledgment','Scope of Work','Safety Agreement','Offer Letter'].map(n => ({ name:n, signed:false })) });
  const pkg = sendHirePackage(a, emp, token);          // Hiring Agent: e-sign packet (tax forms + state paperwork) out automatically
  sendCandidateComms(a, 'You’re approved — complete your new-hire paperwork',
    `Hi ${a.firstName},\n\nGreat news — you’re approved for the ${a.position} role. Complete your paperwork here: /portal.html?token=${token}\n\nOnce everything is signed we’ll confirm your start date.`);
  logActivity(`Onboarding: ${emp.name} approved → portal link issued`); save();
  json(res,200,{ employee: emp, portalToken: token, portalUrl: `/portal.html?token=${token}`, hirePackage: { id: pkg.id, docs: pkg.docs.map(d => d.name), status: pkg.status } });
};
routes['POST /api/applicants/reject'] = async (req,res,id) => {
  const a = ctx.db.applicants.find(a => a.id === id); if (!a) return json(res,404,{error:'Applicant not found'});
  const b = await body(req); a.status = 'rejected'; a.rejectReason = b.reason || '';
  appHistory(a, 'rejected', b.reason || 'Not selected');
  sendCandidateComms(a, 'Update on your Lines & Logos application',
    `Hi ${a.firstName},\n\nThanks for applying for the ${a.position} role. After careful review we won’t be moving forward this time${b.reason ? ` (${b.reason})` : ''}. We keep applications on file and reach out when a matching role opens — especially in ${a.city || 'your area'}.`);
  logActivity(`Applicant ${a.firstName} ${a.lastName} rejected`); save(); json(res,200,{ ok:true });
};

/* ---- ATS completion: candidate self-booking, status pipeline, recruiting ---- */
routes['GET /api/candidate'] = async (req,res) => {
  const token = new URL(req.url, 'http://x').searchParams.get('token') || '';
  const a = ctx.db.applicants.find(x => x.token === token);
  if (!a) return json(res,404,{ error:'Invalid or expired application link.' });
  const mine = ctx.db.interviews.filter(i => i.applicantId === a.id && i.status === 'scheduled').map(i => i.when);
  json(res,200,{ name: `${a.firstName} ${a.lastName}`, position: a.position, status: a.status,
    history: a.history || [], booked: mine[0] || null,
    slots: upcomingInterviewSlots(mine, 10), resumeUploaded: !!a.resume });
};
routes['POST /api/candidate/book'] = async (req,res) => {
  const b = await body(req);
  const a = ctx.db.applicants.find(x => x.token === b.token);
  if (!a) return json(res,404,{ error:'Invalid or expired application link.' });
  const slot = String(b.slot || '');
  const mine = ctx.db.interviews.filter(i => i.applicantId === a.id && i.status === 'scheduled').map(i => i.when);
  if (!upcomingInterviewSlots(mine, 10).includes(slot)) return json(res,400,{ error:'That slot is no longer available — pick another.' });
  for (const iv of ctx.db.interviews.filter(i => i.applicantId === a.id && i.status === 'scheduled')) iv.status = 'canceled';
  const iv = { id: uid('iv'), applicantId: a.id, name: `${a.firstName} ${a.lastName}`, position: a.position,
    when: slot, status: 'scheduled', link: 'Details sent by email — reply to reschedule', reminded: false, createdAt: new Date().toISOString() };
  ctx.db.interviews.push(iv);
  ctx.db.events.push({ id: uid('ev'), title: `Interview: ${iv.name} (${a.position})`, when: slot });
  a.status = 'interview-scheduled'; appHistory(a, 'interview-scheduled', 'Candidate self-booked ' + slot);
  sendCandidateComms(a, 'Your Lines & Logos interview is booked',
    `Hi ${a.firstName},\n\nYou're booked for ${new Date(slot).toLocaleString('en-US', { timeZone: 'America/Chicago' })} CT for the ${a.position} role. Reply to this message to reschedule.`);
  logActivity(`Interview booked: ${iv.name} → ${slot}`); save();
  json(res,200,{ interview: iv });
};
routes['POST /api/applicants/status'] = async (req,res) => {
  const b = await body(req); const a = ctx.db.applicants.find(x => x.id === b.id);
  if (!a) return json(res,404,{ error:'Applicant not found' });
  const ALLOWED = ['new','screening','interview-scheduled','offer','approved','rejected','hired','onboarding'];
  if (!ALLOWED.includes(b.status)) return json(res,400,{ error:'Invalid status. Use: ' + ALLOWED.join(', ') });
  a.status = b.status; appHistory(a, b.status, b.note || 'Status updated by team');
  sendCandidateComms(a, 'Update on your Lines & Logos application',
    `Hi ${a.firstName},\n\nStatus update on your ${a.position} application: ${b.status}${b.note ? ' — ' + b.note : ''}.`);
  save(); json(res,200,{ ok:true, status: a.status });
};
routes['GET /api/applicant-resume'] = async (req,res) => {
  const ru = gate(req,res,STAFF); if (!ru) return;
  const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
  const a = ctx.db.applicants.find(x => x.id === id);
  if (!a || !a.resume) return json(res,404,{ error:'Resume not found' });
  const buf = fs.readFileSync(path.join(ROOT, a.resume.file));
  res.writeHead(200, { 'Content-Type': a.resume.mime, 'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename="${(a.resume.originalName || 'resume').replace(/"/g, '')}"` });
  res.end(buf);
};
routes['GET /api/chat-upload'] = async (req,res) => {          // staff download of a chat attachment (files are no longer web-served)
  const cu = gate(req,res,STAFF); if (!cu) return;
  const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
  const u = (ctx.db.chatUploads || []).find(x => x.id === id);
  if (!u) return json(res,404,{ error:'Attachment not found' });
  try {
    const buf = fs.readFileSync(path.join(ROOT, u.file));
    res.writeHead(200, { 'Content-Type': u.type, 'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename="${String(u.name || 'attachment').replace(/"/g,'')}"` });
    res.end(buf);
  } catch { json(res,404,{ error:'Attachment file missing' }); }
};
routes['GET /api/careers/signals'] = async (req,res) => {
  const byCity = {}, bySvc = {}, byPos = {};
  for (const l of ctx.db.leads){ if (l.city) byCity[l.city] = (byCity[l.city] || 0) + 1; if (l.service) bySvc[l.service] = (bySvc[l.service] || 0) + 1; }
  for (const a of ctx.db.applicants) if (a.position) byPos[a.position] = (byPos[a.position] || 0) + 1;
  const top = (o,n) => Object.entries(o).sort((x,y) => y[1] - x[1]).slice(0,n).map(([name,count]) => ({ name, count }));
  json(res,200,{ hotCities: top(byCity,5), hotServices: top(bySvc,5), applicantsByRole: top(byPos,6),
    applicantsTotal: ctx.db.applicants.length, generatedAt: new Date().toISOString() });
};
routes['GET /api/careers/schools'] = async (req,res) => {
  seedCareersConfig();
  json(res,200,{ schools: ctx.db.settings.careers.schools, referralBonus: ctx.db.settings.careers.referralBonus });
};
routes['POST /api/careers/referral'] = async (req,res) => {
  seedCareersConfig();
  const b = await body(req);
  if (!b.referrerName || !b.referrerEmail || !b.candidateName) return json(res,400,{ error:'Your name, your email, and the candidate’s name are required.' });
  if (!b.consent) return json(res,400,{ error:'Please confirm the candidate agreed to be referred.' });
  const ref = { id: uid('ref'), referrerName: String(b.referrerName).slice(0,80), referrerEmail: String(b.referrerEmail).slice(0,120),
    referrerPhone: String(b.referrerPhone||'').slice(0,30), candidateName: String(b.candidateName).slice(0,80),
    candidateContact: String(b.candidateContact||'').slice(0,120), relationship: String(b.relationship||'').slice(0,60),
    note: String(b.note||'').slice(0,500), status: 'new', bonus: ctx.db.settings.careers.referralBonus, createdAt: new Date().toISOString() };
  (ctx.db.referrals ||= []).push(ref);
  notify('admin', 'New employee referral', `${ref.referrerName} referred ${ref.candidateName}${ref.relationship ? ` (${ref.relationship})` : ''}`);
  logActivity(`Referral: ${ref.referrerName} → ${ref.candidateName}`); save();
  json(res,201,{ referralId: ref.id, bonus: ref.bonus });
};

};
