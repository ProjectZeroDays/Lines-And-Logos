/* router-server — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const http = require('http');
const fs = require('fs');
const path = require('path');
const log = require('../lib/logger');

module.exports = function (ctx) {
const { AGENT_CATALOG, CHAT_UPLOAD_DIR, DB_FILE, FIELD, PORT, ROOT, STAFF, affByToken, affPct, affiliateDashboard, agents, analyzeInquiry, applyCors, applyHsts, approveQuote, auditAgent, auth, body, creditAffiliate, daysOverdue, ensurePush, gate, govAllows, json, load, logActivity, notify, notifyAffiliate, publicBrain, pushIdentity, pushToRole, requestAffiliatePayout, respondInquiry, routeToAgentKey, routes, save, serveStatic, serviceBrain, signContract, uid } = ctx;
/* ================= router ================= */
process.on('uncaughtException', e => log.error('uncaughtException', { stack: String(e && e.stack || e) })); // log, keep serving
process.on('unhandledRejection', e => log.error('unhandledRejection', { stack: String(e && e.stack || e) }));
const ID_ACTIONS = {
  'quotes/convert':'POST /api/quotes/convert', 'jobs/dispatch':'POST /api/jobs/dispatch', 'jobs/status-update':'POST /api/jobs/status-update',
  'checklists/run':'POST /api/checklists/run', 'invoices/remind':'POST /api/invoices/remind',
  'applicants/approve':'POST /api/applicants/approve', 'applicants/reject':'POST /api/applicants/reject',
  'approvals/decide':'POST /api/approvals/decide', 'content/repurpose':'POST /api/content/repurpose',
  'payouts/pay':'POST /api/payouts/pay', 'affiliates/approve':'POST /api/affiliates/approve', 'affiliates/suspend':'POST /api/affiliates/suspend',
};
/* Field crew legitimately dispatch/update jobs and run checklists; everything else
   (hiring, payouts, affiliates, approvals, quote conversion, invoicing) is staff-only. */
const ID_ACTION_FIELD_OK = new Set(['jobs/dispatch','jobs/status-update','checklists/run']);
const PATCHABLE = { leads:'leads', jobs:'jobs', invoices:'invoices', candidates:'candidates', campaigns:'campaigns', tickets:'tickets', quotes:'quotes', content:'content', accounts:'accounts', employees:'employees', vendors:'vendors', purchaseOrders:'purchaseOrders', payments:'payments', tasks:'tasks', timeEntries:'timeEntries', 'time-entries':'timeEntries', checklistRuns:'checklistRuns', expenses:'expenses', revenue:'revenue', feedback:'feedback', applicants:'applicants', employeeOnboardings:'employeeOnboardings', clientOnboardings:'clientOnboardings', surveys:'surveys', followUps:'followUps', payouts:'payouts', financialAlerts:'financialAlerts', affiliates:'affiliates', interviews:'interviews', commissions:'commissions', filings:'filings' };

/* ================= CANONICAL OVERRIDES (must follow all earlier definitions) ================= */
/* v2 runtime defines shadowing handlers above; these are the authoritative ones for our pages. */
routes['POST /api/agent/inquiries/analyze'] = async (req,res) => {
  const fresh = ctx.db.inquiries.filter(i => i.status === 'new'); fresh.forEach(analyzeInquiry);
  save(); json(res,200,{ analyzed: fresh.length, inquiries: ctx.db.inquiries });
};
routes['POST /api/agent/inquiries/respond'] = async (req,res) => {
  const b = await body(req);
  const targets = b.id ? ctx.db.inquiries.filter(i => i.id === b.id) : ctx.db.inquiries.filter(i => i.status === 'analyzed');
  await Promise.all(targets.map(respondInquiry)); save();
  json(res,200,{ responded: targets.length });
};
routes['POST /api/chat'] = async (req,res) => {                              // customer-service agent chat
  const b = await body(req);
  let chat = ctx.db.chats.find(c => c.session === b.session);
  if (!chat){ chat = { id: uid('ch'), session: b.session || uid('sess'), messages: [] }; ctx.db.chats.unshift(chat); }
  chat.messages.push({ from: 'customer', text: b.message, at: new Date().toISOString() });
  const a = serviceBrain(b.message);
  const reply = { from: 'agent', text: (a && a.reply && a.service && a.service !== 'unknown') ? a.reply : publicBrain(b.message), at: new Date().toISOString() };   // reconcile: internal concierge defers to the shared public brain when it has no match
  chat.messages.push(reply);
  logActivity(`AI chat (${chat.session.slice(0,8)}): customer asked — agent replied (${a.service})`);
  save(); json(res,200,{ reply: reply.text, agent: a, session: chat.session, thread: chat.messages.slice(-20) });
};
routes['GET /api/reviews'] = async (req,res) => {                            // authed → all; public → approved
  const u = auth(req);
  const norm = r => ({ ...r, author: r.author || r.name || 'Customer', company: r.company || '', photos: r.photos || r.pics || [] });
  json(res,200, (u ? ctx.db.reviews : ctx.db.reviews.filter(r => r.status === 'approved')).map(norm));
};
/* dispatcher dispatches /api/<reviews|gallery>/<id>/<action> to these keys */
routes['POST /api/reviews/approve'] = async (req,res, id) => {
  const r = ctx.db.reviews.find(r => r.id === id); if (!r) return json(res,404,{error:'Review not found'});
  r.status = 'approved'; r.approvedAt = new Date().toISOString();
  logActivity(`Review by ${r.author || r.name} approved for the website`); save(); json(res,200,r);
};
routes['POST /api/reviews/reject'] = async (req,res, id) => {
  const r = ctx.db.reviews.find(r => r.id === id); if (!r) return json(res,404,{error:'Review not found'});
  r.status = 'rejected'; save(); json(res,200,r);
};
routes['POST /api/gallery/approve'] = async (req,res, id) => {
  const g = ctx.db.gallery.find(g => g.id === id); if (!g) return json(res,404,{error:'Not found'});
  g.status = 'approved'; g.approvedBy = 'admin'; g.approvedAt = new Date().toISOString();
  logActivity(`Gallery item approved by admin: ${g.caption}`); save(); json(res,200,g);
};
routes['POST /api/gallery/reject'] = async (req,res, id) => {
  const g = ctx.db.gallery.find(g => g.id === id); if (!g) return json(res,404,{error:'Not found'});
  g.status = 'rejected'; save(); json(res,200,g);
};

const metrics = require('../lib/metrics');
const { createLimiter, clientIp } = require('../lib/ratelimit');
const publicWriteLimiter = createLimiter({ windowMs: 60e3, max: Number(process.env.LL_PUBLIC_RATE_PER_MIN || 60) });
const server = http.createServer(async (req,res) => {
  const t0 = Date.now();
  metrics.start();
  res.on('finish', () => { metrics.end(req.method, res.statusCode, Date.now() - t0); if (!req.url.startsWith('/assets/') && !req.url.startsWith('/icons/')) log.info('request', { method: req.method, path: req.url.split('?')[0], status: res.statusCode, ms: Date.now() - t0 }); });
  try {
    /* Phase 3 — security headers on every response */
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self' https://api.stripe.com https://openrouter.ai https://api.anthropic.com https://generativelanguage.googleapis.com; frame-ancestors 'none'; base-uri 'self'");
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    applyCors(req, res); applyHsts(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    // authenticated staff download for files attached in the public website chat
    const chatAttachmentMatch = p.match(/^\/api\/chat-attachment\/([A-Za-z0-9]+)$/);
    if (chatAttachmentMatch && req.method === 'GET') {
      if (!auth(req)) return json(res,401,{error:'Unauthorized'});
      const item = (ctx.db.chatUploads || []).find(a => a.id === chatAttachmentMatch[1]);
      if (!item) return json(res,404,{error:'Attachment not found'});
      const fp = path.join(ROOT, item.file);
      if (!fp.startsWith(CHAT_UPLOAD_DIR + path.sep) || !fs.existsSync(fp)) return json(res,404,{error:'Attachment file not found'});
      res.writeHead(200,{'Content-Type':item.type,'Content-Length':item.size,'Content-Disposition':`attachment; filename="${item.name.replace(/"/g,'_')}"`});
      return fs.createReadStream(fp).pipe(res);
    }

    // client e-sign: GET /api/sign/<token> (view) / POST (sign)
    const signMatch = p.match(/^\/api\/sign\/([^/]+)$/);
    if (signMatch) {
      if (req.method === 'GET') {
        const c = ctx.db.contracts.find(c => c.signToken === signMatch[1]);
        if (!c) return json(res,404,{error:'Contract not found'});
        const lead = ctx.db.leads.find(l => l.id === c.leadId);
        return json(res,200,{ id:c.id, title:c.title, amount:c.amount, body:c.body, status:c.status, company:lead?lead.company:'', signerName:c.signerName||'', signedAt:c.signedAt||null });
      }
      if (req.method === 'POST') {
        const b = await body(req);
        if (!b.signerName || !b.signature) return json(res,400,{error:'Name and signature required'});
        return json(res,200, signContract(signMatch[1], b.signerName, b.signature));
      }
    }

    // web push: GET /api/push/vapid · POST /api/push/subscribe|unsubscribe|test
    const pushMatch = p.match(/^\/api\/push\/(vapid|subscribe|unsubscribe|test)$/);
    if (pushMatch) {
      const id = pushIdentity(req);
      if (!id) return json(res, 401, { error: 'Unauthorized' });
      ensurePush();
      if (pushMatch[1] === 'vapid' && req.method === 'GET')
        return json(res, 200, { publicKey: ctx.db.settings.push.vapid.publicKey });
      if (pushMatch[1] === 'subscribe' && req.method === 'POST') {
        const b = await body(req);
        const sub = b.subscription;
        if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth)
          return json(res, 400, { error: 'Invalid push subscription' });
        const subs = ctx.db.settings.push.subs;
        const existing = subs.find(s => s.subscription.endpoint === sub.endpoint);
        if (existing) { existing.role = id.role; existing.identity = id.id; existing.updatedAt = new Date().toISOString(); }
        else subs.push({ role: id.role, identity: id.id, subscription: sub, createdAt: new Date().toISOString() });
        logActivity(`Push subscription registered — ${id.role} dashboard`);
        save(); return json(res, 201, { ok: true, role: id.role, subs: subs.length });
      }
      if (pushMatch[1] === 'unsubscribe' && req.method === 'POST') {
        const b = await body(req);
        ctx.db.settings.push.subs = ctx.db.settings.push.subs.filter(s => s.subscription.endpoint !== b.endpoint);
        save(); return json(res, 200, { ok: true });
      }
      if (pushMatch[1] === 'test' && req.method === 'POST') {
        const page = { admin: '/dashboard.html', contractor: '/portal.html', client: '/customer.html', affiliate: '/affiliate.html' }[id.role];
        const out = await pushToRole(id.role, 'Lines & Logos — push is live', `Test notification for the ${id.role} dashboard. You\'re all set.`, page);
        return json(res, 200, out);
      }
      return json(res, 405, { error: 'Method not allowed' });
    }

    // client dashboard: GET /api/client/<token>
    const clientMatch = p.match(/^\/api\/client\/([^/]+)(\/review)?$/);
    if (clientMatch && req.method === 'GET' && !clientMatch[2]) {
      const c = ctx.db.contracts.find(c => c.signToken === clientMatch[1]);
      if (!c) return json(res,404,{error:'Client portal not found'});
      const lead = ctx.db.leads.find(l => l.id === c.leadId);
      const acct = ctx.db.accounts.find(a => a.name === (lead ? lead.company : ''));
      const jobs = acct ? ctx.db.jobs.filter(j => j.accountId === acct.id) : [];
      const invoices = acct ? ctx.db.invoices.filter(i => i.accountId === acct.id) : [];
      return json(res,200,{
        company: lead ? lead.company : c.title,
        contracts: ctx.db.contracts.filter(x => x.leadId === c.leadId),
        quotes: ctx.db.leads.filter(l => l.id === c.leadId).map(l => ({ service:l.service, amount:l.quoteAmount||null, stage:l.stage, status:l.stage==='quoted'?'awaiting approval':l.stage })),
        jobs: jobs.map(j => ({ title:j.title, due:j.due, status:j.status, crew:j.crew, value:j.value })),
        invoices: invoices.map(i => ({ number:i.number, amount:i.amount, status:i.status, issued:i.issued })),
        messages: lead ? ctx.db.messages.filter(m => m.to === lead.email).slice(-20) : [],
        reminders: ctx.db.reminders.filter(r => jobs.some(j => j.id === r.jobId)),
      });
    }
    if (clientMatch && req.method === 'POST') {                             // client leaves a review
      const c = ctx.db.contracts.find(c => c.signToken === clientMatch[1]);
      if (!c) return json(res,404,{error:'Client portal not found'});
      const b = await body(req);
      if (!b.text || !b.author) return json(res,400,{error:'Review text and author required'});
      const lead = ctx.db.leads.find(l => l.id === c.leadId);
      const r = { id: uid('rv'), author: b.author, company: lead ? lead.company : '', rating: Math.min(5, Math.max(1, +b.rating || 5)),
        text: b.text, photos: b.photos || [], status: 'pending', createdAt: new Date().toISOString() };
      ctx.db.reviews.unshift(r);
      notify(ctx.db.settings.quotes.approvalEmail, `Review awaiting approval — ${r.author}`, `"${r.text.slice(0,90)}" — approve to show it on the website.`, ['in-app']);
      logActivity(`New review from ${r.author} — pending approval`);
      save(); return json(res,201,{ id: r.id, status: 'pending' });
    }

    // owner quote approval: POST /api/agent/approve-quote/<leadId>
    const apprMatch = p.match(/^\/api\/agent\/approve-quote\/([^/]+)$/);
    if (apprMatch && req.method === 'POST') { const u = gate(req,res,STAFF); if (!u) return; return json(res,200, approveQuote(apprMatch[1])); }

    // portal: /api/portal/<token>[/sign]
    // moderation: /api/reviews|gallery/<id>/approve|reject
    const modMatch = p.match(/^\/api\/(reviews|gallery)\/([^/]+)\/(approve|reject)$/);
    if (modMatch && req.method === 'POST') {
      const mu = gate(req,res,STAFF); if (!mu) return;
      const item = ctx.db[modMatch[1]].find(x => x.id === modMatch[2]);
      if (!item) return json(res,404,{error:'Not found'});
      item.status = modMatch[3] === 'approve' ? 'approved' : 'rejected';
      item.moderatedAt = new Date().toISOString();
      logActivity(`${modMatch[1].slice(0,-1)} ${item.status}: ${item.name || item.caption || item.id}`);
      save(); return json(res,200,item);
    }

    // events: PATCH /api/events/<id> (calendar edits, shipping updates)
    const evMatch = p.match(/^\/api\/events\/([^/]+)$/);
    if (evMatch && req.method === 'PATCH') {
      const eu = gate(req,res,STAFF); if (!eu) return;
      const ev = ctx.db.events.find(e => e.id === evMatch[1]); if (!ev) return json(res,404,{error:'Event not found'});
      Object.assign(ev, await body(req));
      if (ev.type === 'shipping' && ev.meta && ev.meta.status === 'delivered') logActivity(`Shipping delivered: ${ev.title}`);
      save(); return json(res,200,ev);
    }

    // doc-path aliases: /api/admin/applicants/<id>/approve|reject (THREAD_HANDOVER.md §Team)
    const adminAppr = p.match(/^\/api\/admin\/applicants\/([^/]+)\/(approve|reject)$/);
    if (adminAppr && req.method === 'POST') {
      const au = gate(req,res,STAFF); if (!au) return;
      return await routes['POST /api/applicants/' + adminAppr[2]](req, res, adminAppr[1]);
    }

    const portalMatch = p.match(/^\/api\/portal\/([^/]+)(\/(sign|clock|location|location-consent|shift))?$/);
    if (portalMatch) {
      const key = `${req.method} /api/portal/${portalMatch[3] || ''}`;
      return await routes[key](req,res,portalMatch[1]);
    }
    // affiliate dashboard: /api/affiliate/<token>[/(lead|payout|profile)] — token is the credential (public)
    const affMatch = p.match(/^\/api\/affiliate\/([^/]+)(\/(lead|payout|profile))?$/);
    if (affMatch) {
      const aff = affByToken(affMatch[1]);
      if (!aff) return json(res,404,{ error:'Affiliate not found — check your dashboard link' });
      const sub = affMatch[3];
      if (!sub && req.method === 'GET') return json(res,200, affiliateDashboard(aff));
      if (sub === 'lead' && req.method === 'POST') {
        const b = await body(req);
        if (!b.name && !b.company) return json(res,400,{ error:'Contact name or company required' });
        if (aff.status !== 'active') return json(res,403,{ error:'Affiliate account is not active' });
        const lead = { id: uid('l'), name: b.name || 'Referral', company: b.company || '', email: b.email || '', phone: b.phone || '',
          city: b.city || '', service: b.service || 'General inquiry', source: 'Affiliate — ' + aff.name, stage: 'new',
          affiliateCode: aff.code, referredBy: aff.name, affiliateNotes: b.notes || '', createdAt: new Date().toISOString() };
        const r = agents.scoreLead(lead); Object.assign(lead, r);
        ctx.db.leads.push(lead);
        /* tag/create the account so commissions follow the customer through jobs & invoices */
        let acct = ctx.db.accounts.find(a => a.name === lead.company);
        if (lead.company && !acct) { acct = { id: uid('a'), name: lead.company, tier: 'C', seats: 0, city: lead.city, renewal: '', goal: lead.service, notes: 'Referred by affiliate ' + aff.name, affiliateCode: aff.code }; ctx.db.accounts.push(acct); }
        else if (acct && !acct.affiliateCode) acct.affiliateCode = aff.code;
        notify(ctx.db.settings.quotes.approvalEmail, `Affiliate referral — ${lead.company || lead.name} (${lead.score}, ${lead.tier})`,
          `${aff.name} referred ${lead.name}${lead.company ? ' · ' + lead.company : ''}${lead.city ? ' · ' + lead.city : ''}. AI-scored ${lead.score}/100 (${lead.tier}) and added to the pipeline.`, ['in-app','email']);
        notifyAffiliate(aff, `Referral received: ${lead.company || lead.name}`, `AI score ${lead.score}/100 (${lead.tier}) — our team takes it from here. You earn ${affPct(aff)}% when the first job completes.`);
        logActivity(`Affiliate ${aff.name} referred ${lead.company || lead.name} — scored ${lead.score} (${lead.tier})`);
        save(); return json(res,201,{ ok:true, lead: { id: lead.id, score: lead.score, tier: lead.tier, stage: lead.stage } });
      }
      if (sub === 'payout' && req.method === 'POST') return json(res,200, requestAffiliatePayout(aff));
      if (sub === 'profile' && req.method === 'PATCH') {
        const b = await body(req);
        ['payoutMethod','phone','audience'].forEach(k => { if (b[k] !== undefined) aff[k] = b[k]; });
        save(); return json(res,200,{ ok:true, affiliate: affiliateDashboard(aff).affiliate });
      }
      return json(res,405,{ error:'Method not allowed' });
    }
    // id actions: /api/<coll>/<id>/<action>
    const actMatch = p.match(/^\/api\/([a-zA-Z-]+)\/([^/]+)\/([a-z-]+)$/);
    if (actMatch && req.method === 'POST') {
      const k = `${actMatch[1]}/${actMatch[3]}`;
      if (ID_ACTIONS[k]) {
        const actU = gate(req,res,ID_ACTION_FIELD_OK.has(k) ? FIELD : STAFF); if (!actU) return;
        return await routes[ID_ACTIONS[k]](req,res,actMatch[2]);
      }
    }
    // agents: /api/agents/<key>/run — same governance as /api/agent/* (kill switch + audit)
    const agentMatch = p.match(/^\/api\/agents\/([a-z-]+)\/run$/);
    if (agentMatch && req.method === 'POST') {
      const agU = gate(req,res,STAFF); if (!agU) return;
      const g = govAllows(agentMatch[1]);
      auditAgent(req, agentMatch[1], g.ok ? 'allowed' : 'blocked', g.reason || '');
      if (!g.ok) return json(res, 423, { error: g.reason });
      const out = await routes['POST /api/agents/run'](req,res,agentMatch[1]);
      auditAgent(req, agentMatch[1], 'ran', '');
      return out;
    }
    // PATCH / DELETE: /api/<coll>/<id>
    const idMatch = p.match(/^\/api\/([a-zA-Z-]+)\/([^/]+)$/);
    if (idMatch && req.method === 'PATCH' && PATCHABLE[idMatch[1]]) {
      const pu = gate(req,res,STAFF); if (!pu) return;
      const coll = PATCHABLE[idMatch[1]];
      const item = ctx.db[coll].find(x => x.id === idMatch[2]); if (!item) return json(res,404,{error:'Not found'});
      const patch = await body(req); delete patch.id;   // never allow overwriting the id
      Object.assign(item, patch);
      // auto overdue detection on invoice patch
      if (coll === 'invoices' && item.status === 'sent' && daysOverdue(item) > 0) item.status = 'overdue';
      // onboarding auto-complete when every step is done
      if ((coll === 'employeeOnboardings' || coll === 'clientOnboardings') && Array.isArray(item.steps)
          && item.steps.length && item.steps.every(s => s.done) && item.status !== 'complete') {
        item.status = 'complete'; item.completedAt = new Date().toISOString().slice(0,10);
        logActivity(`Onboarding complete: ${item.name || item.company}`);
      }
      // job completed → affiliate commission credit (if the job came through a partner)
      if (coll === 'jobs' && item.status === 'complete') creditAffiliate({ job: item });
      logActivity(`Updated ${idMatch[1]} ${item.name||item.title||item.number||item.id}`);
      save(); return json(res,200,item);
    }
    if (idMatch && req.method === 'DELETE' && PATCHABLE[idMatch[1]]) {
      const du = gate(req,res,STAFF); if (!du) return;
      const coll = PATCHABLE[idMatch[1]];
      const idx = ctx.db[coll].findIndex(x => x.id === idMatch[2]); if (idx < 0) return json(res,404,{error:'Not found'});
      const [removed] = ctx.db[coll].splice(idx, 1);
      logActivity(`Deleted ${idMatch[1]} ${removed.name||removed.title||removed.number||idMatch[2]}`);
      save(); return json(res,200,{ ok:true, removed });
    }

    let key = `${req.method} ${p}`;
    /* template fallback: /api/things/:id style routes (registered with :params) */
    let tplArgs = [];
    if (!routes[key]) {
      const psegs = p.split('/').filter(Boolean);
      outer: for (const k of Object.keys(routes)) {
        const sp = k.indexOf(' ');
        if (k.slice(0, sp) !== req.method) continue;
        const ksegs = k.slice(sp + 1).split('/').filter(Boolean);
        if (ksegs.length !== psegs.length || !ksegs.some(s => s.startsWith(':'))) continue;
        const args = [];
        for (let i = 0; i < ksegs.length; i++) {
          if (ksegs[i].startsWith(':')) args.push(psegs[i]);
          else if (ksegs[i] !== psegs[i]) continue outer;
        }
        key = k; tplArgs = args; break;
      }
    }
    const PUBLIC_PATHS = ['/api/health','/api/ready','/api/integrations/quickbooks/callback','/api/sms/webhook','/api/login','/api/setup/status','/api/setup/admin','/api/apply','/api/quote-request','/api/passkey/login','/api/forgot','/api/reset','/api/cron/daily','/api/cron/weekly','/api/inquiry','/api/inquiries','/api/chat','/api/chat-public','/api/survey','/api/review','/api/reviews','/api/gallery','/api/affiliate-program','/api/affiliates/apply','/api/optout','/api/photo-requests','/api/newsletter/subscribe','/api/newsletter/unsubscribe','/api/newsletter/open','/api/candidate','/api/candidate/book','/api/careers/signals','/api/careers/schools','/api/careers/referral','/api/case-studies','/api/stripe/webhook','/api/maps/distance','/api/auth/register','/api/auth/login','/api/auth/2fa',
    '/api/auth/totp/setup','/api/auth/totp/enable','/api/auth/passkey/register','/api/auth/passkey/complete','/api/auth/passkey/challenge',
    '/api/account','/api/account/photo','/api/account/job-photo','/api/account/photos','/api/account/dispute','/api/account/modify-request','/api/account/export','/api/account/alerts','/api/account/notes','/api/video/meeting','/api/account/invoices','/api/account/invoice-download'];
    if (routes[key]) {
      if (!auth(req) && !PUBLIC_PATHS.includes(p)) return json(res,401,{error:'Unauthorized'});
      /* throttle anonymous writes to public endpoints (webhooks/cron are authenticated by signature/secret) */
      if (req.method !== 'GET' && !auth(req) && PUBLIC_PATHS.includes(p) && !/^\/api\/(stripe\/webhook|sms\/webhook|cron\/)/.test(p)) {
        const rl = publicWriteLimiter.hit(clientIp(req));
        if (!rl.allowed) { res.setHeader('Retry-After', String(rl.retryAfter)); return json(res,429,{ error:'Too many requests' }); }
      }
      /* ---- centralized role gate (mirrors front-end nav) ---- */
      const u2 = auth(req);
      const role2 = u2 ? (u2.role || 'staff') : null;
      const isAdmin2 = role2 === 'owner' || role2 === 'admin';
      if (!isAdmin2) {
        const isStaff2 = STAFF.includes(role2);
        const write2 = req.method !== 'GET';
        const execArea = /\/api\/(agents|admin|metrics|golive|security|selfheal|improve|exit|integrations|recommendations|disclosures|seo|brandassets|ads-keys|improvements)/;
        const moneyArea = /\/api\/(invoices|expenses|revenue|payments|payouts|commissions|vendors|purchaseorders)/i;
        if (p !== '/api/integrations/quickbooks/callback' && execArea.test(p) && (!isStaff2 || write2)) return json(res,403,{error:'Owner/admin only'});
        if (moneyArea.test(p) && !isStaff2) return json(res,403,{error:'Insufficient access'});
        if (!isStaff2 && write2 && !PUBLIC_PATHS.includes(p) && !/\/api\/(jobs|time-entries|checklists|my|notifications|portal|trip-plans|chat|docs|files|passkeys|gallery|availability|checklist)/i.test(p))
          return json(res,403,{error:'Insufficient access'});
      }
      // Phase-2 agent governance: kill switches gate every agent action; every agent call is audited.
      let agentKey = null;
      if (req.method === 'POST' && p.startsWith('/api/agent/')) {
        agentKey = routeToAgentKey(p);
        const g = govAllows(agentKey);
        auditAgent(req, agentKey, g.ok ? 'allowed' : 'blocked', g.reason || '');
        if (!g.ok) return json(res, 423, { error: g.reason });
      }
      const out = await routes[key](req,res,...tplArgs);
      if (agentKey) auditAgent(req, agentKey, 'ran', '');
      return out;
    }
    /* page-view tracking for HTML pages (privacy-safe: hashed daily uniques) */
    try {
      if (req.method === 'GET' && (p === '/' || p.endsWith('.html') || /\.(html)$/.test(p))) {
        const analytics2 = require('../lib/analytics');
        analytics2.track(ctx.db, req, p === '/' ? '/index.html' : p);
      }
    } catch (e) { /* tracking must never break a page */ }
    serveStatic(req, res, p);
  } catch(e) {
    log.error('request failed', { method: req.method, path: req.url.split('?')[0], stack: String(e && e.stack || e) });
    if (!res.headersSent) json(res,500,{ error: process.env.NODE_ENV === 'production' ? 'Internal server error' : e.message });
  }
});
server.listen(PORT, () => log.info(`Lines & Logos Business Suite v2 → http://localhost:${PORT}`, { agents: AGENT_CATALOG.length, routes: Object.keys(routes).length }));

/* graceful shutdown: flush the db, stop accepting connections, then exit */
let shuttingDown = false;
function shutdown(sig){
  if (shuttingDown) return; shuttingDown = true;
  log.info('shutting down', { signal: sig });
  try { save(); } catch (e) { log.error('final save failed', { error: e.message }); }
  if (typeof ctx.llamaChild !== 'undefined' && ctx.llamaChild) { try { ctx.llamaChild.kill('SIGTERM'); } catch {} }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

/* ================= logistics monitor (server's own timer) ================= */
try {
  const logisticsChanges = require('../lib/logistics-changes');
  const logisticsCtx = () => ({ db: ctx.db, save, uid, logActivity, notify, push: pushToRole });
  const LOGISTICS_INTERVAL = 15 * 60e3; // 15 min
  const logisticsPass = () => {
    try {
      const found = logisticsChanges.monitorEmails(logisticsCtx());
      const reminded = logisticsChanges.tripReminders(logisticsCtx());
      const warned = logisticsChanges.cancellationWatch(logisticsCtx());
      if (found || reminded || warned.length)
        logActivity(`Logistics monitor: ${found} email(s) processed, ${reminded} reminder(s), ${warned.length} cancellation warning(s)`);
    } catch (e) { logActivity('Logistics monitor error: ' + e.message); }
  };
  setInterval(logisticsPass, LOGISTICS_INTERVAL).unref();
  logActivity('Logistics monitor armed (15-min interval)');
} catch (e) { logActivity('Logistics monitor unavailable: ' + e.message); }

/* continuous improvement — full scan once a day on the server's own timer */
try {
  const improve = require('../lib/improve');
  const IMPROVE_INTERVAL = 24 * 60 * 60e3; // daily
  const improvePass = async () => {
    try { await improve.runImprovement(ROOT, ctx.db, { logActivity, notify, save }); }
    catch (e) { logActivity('Improvement pass error: ' + e.message); }
  };
  setTimeout(improvePass, 60e3);            // first pass 1 min after boot
  setInterval(improvePass, IMPROVE_INTERVAL).unref();
  logActivity('Improvement Agent armed (daily scan)');
} catch (e) { logActivity('Improvement Agent unavailable: ' + e.message); }

/* self-heal watchdog — data-integrity pass at boot + every 30 min */
try {
  const selfHeal = require('../lib/selfheal');
  const healCtx = () => ({ db: ctx.db, dataFile: DB_FILE, save, logActivity, notify, reload: load, quiet: true });
  const healPass = () => { try { const a = selfHeal.healNow(healCtx()); if (a.length) logActivity(`Self-heal pass: ${a.length} issue(s) healed`); } catch (e) { logActivity('Self-heal pass error: ' + e.message); } };
  setTimeout(healPass, 30e3);                  // first pass 30s after boot
  setInterval(healPass, 30 * 60e3).unref();  // every 30 min
  logActivity('Self-heal watchdog armed (30-min interval)');
} catch (e) { logActivity('Self-heal watchdog unavailable: ' + e.message); }

/* go-live reminder sweep — nudges owner/admin about overdue launch tasks */
try {
  const golive = require('../lib/golive');
  const golivePass = () => {
    try {
      const r = golive.reminderSweep(ctx.db, { save, logActivity, notify });
      if (r.nudges) logActivity(`Go Live nudge sent — ${r.daysLeft} day(s) to launch, checklist ${r.pct}%`);
    } catch (e) { logActivity('Go Live sweep error: ' + e.message); }
  };
  setInterval(golivePass, 6 * 60 * 60e3).unref();   // every 6 h
  logActivity('Go Live reminder sweep armed (6-h interval)');
} catch (e) { logActivity('Go Live sweep unavailable: ' + e.message); }

/* job-offer expiry sweep — reminders at 12h, expiry at 24h */
try {
  const scheduling = require('../lib/scheduling');
  const schedSweep = () => {
    try {
      const r = scheduling.sweep(ctx.db, { logActivity, notify, push: pushToRole });
      if (r.reminded || r.expired) logActivity(`Job-offer sweep: ${r.reminded} reminder(s), ${r.expired} expired`);
    } catch (e) { logActivity('Job-offer sweep error: ' + e.message); }
  };
  setInterval(schedSweep, 60 * 60e3).unref();       // hourly
  logActivity('Job-offer sweep armed (hourly)');
} catch (e) { logActivity('Job-offer sweep unavailable: ' + e.message); }

/* license/insurance renewal sweep — daily */
try {
  const licensing = require('../lib/licensing');
  const licSweep = () => {
    try {
      const r = licensing.sweep(ctx.db, { notify, push: pushToRole });
      if (r.nudges) logActivity(`Licensing sweep: ${r.nudges} renewal nudge(s) sent`);
    } catch (e) { logActivity('Licensing sweep error: ' + e.message); }
  };
  setInterval(licSweep, 24 * 60 * 60e3).unref();
  logActivity('License & Insurance sweep armed (daily)');
} catch (e) { logActivity('Licensing sweep unavailable: ' + e.message); }

/* funding grant sweep — weekly re-match against profile */
try {
  const funding = require('../lib/funding');
  const fundSweep = () => {
    try {
      const r = funding.sweep(ctx.db, { notify, push: pushToRole, save });
      if (r.newEligible) logActivity(`Funding sweep: ${r.newEligible} new grant match(es)`);
    } catch (e) { logActivity('Funding sweep error: ' + e.message); }
  };
  setInterval(fundSweep, 7 * 24 * 60 * 60e3).unref();
  logActivity('Funding grant sweep armed (weekly)');
} catch (e) { logActivity('Funding sweep unavailable: ' + e.message); }

};
