/* governance — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const fs = require('fs');
const path = require('path');
const securityAgent = require('../lib/security');
const seoAgent = require('../lib/seo');
const quickbooks = require('../lib/quickbooks');
const twilio = require('../lib/twilio');
const { redact, stripWritable } = require('../lib/redact');

module.exports = function (ctx) {
const { CLIENT_STEPS, CRON_SECRET, DB_FILE, EMP_STEPS, ROOT, TAX_RATES, acctName, addAccountNote, addInquiry, agents, auth, backupDb, body, buildQuote, capacity, careerReminders, chatAnswer, collRoutes, computePnl, crmSweep, deliverDueShipments, draftProcurement, equipmentAlerts, financeScan, freshSteps, json, load, logActivity, materialsForJob, memoryCaptureFromActivity, notify, notifyAffiliate, payAffiliate, payPayout, placeOrder, pushToRole, routes, runPayroll, save, scheduleInterview, sendEmail, seoAudit, serviceBrain, spendAudit, stripeOverview, uid, weeklyMemo, withProgress } = ctx;
ctx.routeToAgentKey = routeToAgentKey;   // hoisted: visible to modules loaded later
ctx.govAllows = govAllows;   // hoisted: visible to modules loaded later
ctx.auditAgent = auditAgent;   // hoisted: visible to modules loaded later
ctx.publicBrain = publicBrain;   // hoisted: visible to modules loaded later
ctx.introEmailBody = introEmailBody;   // hoisted: visible to modules loaded later
ctx.prospectScout = prospectScout;   // hoisted: visible to modules loaded later
/* ================= AGENT GOVERNANCE (Phase 2) ================= */
const AGENT_TIERS = ['recommend','auto-low','auto-mid','human-gate'];
function agentGov(){ return ctx.db.settings.agentGovernance ||= { masterEnabled: true, agents: {} }; }
function agentGovEntry(key){
  const g = agentGov();
  g.agents[key] ||= { tier: 'recommend', dollarCap: 0, scopes: [], killSwitch: false, note: '' };
  return g.agents[key];
}
function routeToAgentKey(p){
  const seg = (p.split('/')[3] || '').toLowerCase();
  const map = { prospect:'scout', 'content-ideas':'social', 'inquiries':'inbox', 'reviews':'replies' };
  return map[seg] || seg;
}
function govAllows(key){
  const g = agentGov();
  if (!g.masterEnabled) return { ok:false, reason:'Agent operations globally disabled (master switch is off)' };
  const e = g.agents[key];
  if (e && e.killSwitch) return { ok:false, reason:`Agent "${key}" is disabled by its kill switch` };
  return { ok:true };
}
function auditAgent(req, key, status, extra){
  (ctx.db.agentAudits ||= []).push({ id: uid('aud'), at: new Date().toISOString(), agent: key,
    actor: (auth(req)||{}).email || 'system', path: new URL(req.url,'http://x').pathname,
    status, detail: String(extra||'').slice(0,200) });
  if (ctx.db.agentAudits.length > 500) ctx.db.agentAudits = ctx.db.agentAudits.slice(-500);
}

routes['GET /api/agent-governance'] = async (req,res) => {
  const g = agentGov();
  json(res,200,{ masterEnabled: g.masterEnabled, tiers: AGENT_TIERS,
    agents: AGENT_CATALOG.map(a => ({ key: a.key, name: a.name, ...(g.agents[a.key] || { tier:'recommend', dollarCap:0, scopes:[], killSwitch:false, note:'' }) })) });
};
routes['POST /api/agent-governance'] = async (req,res) => {
  const b = await body(req);
  const g = agentGov();
  if (b.masterEnabled != null){ g.masterEnabled = !!b.masterEnabled; logActivity(`Agent governance: master switch ${g.masterEnabled ? 'ON' : 'OFF'}`); }
  if (b.agent){
    const e = agentGovEntry(b.agent);
    if (b.tier){ if (!AGENT_TIERS.includes(b.tier)) return json(res,400,{ error:'Invalid tier: ' + AGENT_TIERS.join(', ') }); e.tier = b.tier; }
    if (b.dollarCap != null) e.dollarCap = Math.max(0, Math.min(100000, Number(b.dollarCap) || 0));
    if (b.scopes != null) e.scopes = (Array.isArray(b.scopes) ? b.scopes : String(b.scopes).split(',')).map(s => s.trim()).filter(Boolean).slice(0,20);
    if (b.killSwitch != null){ e.killSwitch = !!b.killSwitch; logActivity(`Agent governance: ${b.agent} kill switch ${e.killSwitch ? 'ENGAGED' : 'released'}`); }
    if (b.note != null) e.note = String(b.note).slice(0,300);
  }
  save();
  json(res,200,{ ok:true });
};
routes['GET /api/agent-audits'] = async (req,res) => json(res,200, (ctx.db.agentAudits || []).slice(-120).reverse());
routes['POST /api/agent/eval'] = async (req,res) => {
  const scenarios = [
    { brain:'public', q:'what areas do you serve?', expect:['memphis','mile'] },
    { brain:'public', q:'do you offer financing or payments?', expect:['payment','financ'] },
    { brain:'public', q:'how long does a gym floor refinish take?', expect:['day','week'] },
    { brain:'public', q:'can I book a walkthrough?', expect:['walkthrough','book'] },
    { brain:'service', q:'help me book a site visit', expect:['walkthrough','book','visit'] }
  ];
  const results = scenarios.map(s => {
    const reply = s.brain === 'service' ? String((serviceBrain(s.q)||{}).reply || '') : publicBrain(s.q);
    const text = reply.toLowerCase();
    const hits = s.expect.filter(w => text.includes(w));
    return { scenario: s.q, brain: s.brain, pass: hits.length > 0, hits, miss: s.expect.filter(w => !hits.includes(w)), reply: reply.slice(0,140) };
  });
  const score = Math.round(results.filter(r => r.pass).length / results.length * 100);
  ctx.db.settings.agentGovernance ||= { masterEnabled:true, agents:{} };
  ctx.db.settings.agentGovernance.lastEval = { at: new Date().toISOString(), score, results };
  (ctx.db.settings.agentGovernance.evalHistory ||= []).push({ at: new Date().toISOString(), score });
  if (ctx.db.settings.agentGovernance.evalHistory.length > 24) ctx.db.settings.agentGovernance.evalHistory = ctx.db.settings.agentGovernance.evalHistory.slice(-24);
  save();
  logActivity(`Agent evaluation harness: ${score}% (${results.filter(r=>r.pass).length}/${results.length} scenarios passed)`);
  json(res,200,{ score, results });
};

routes['GET /api/referrals'] = async (req,res) => json(res,200, ctx.db.referrals || []);
routes['GET /api/case-studies'] = async (req,res) => json(res,200, (ctx.db.caseStudies || []).filter(s => s.clientApproved));
routes['POST /api/case-studies'] = async (req,res) => {
  const b = await body(req);
  if (!b.title || !b.facilityType || !b.city || !b.scope || !b.summary) return json(res,400,{ error:'title, facilityType, city, scope, and summary are required.' });
  const s = { id: uid('cs'), title: String(b.title).slice(0,140), facilityType: String(b.facilityType).slice(0,60),
    city: String(b.city).slice(0,60), scope: String(b.scope).slice(0,200), summary: String(b.summary).slice(0,2000),
    timeline: String(b.timeline||'').slice(0,300), evidenceNote: String(b.evidenceNote||'').slice(0,300),
    clientApproved: !!b.clientApproved, publishedAt: new Date().toISOString() };
  (ctx.db.caseStudies ||= []).push(s);
  logActivity(`Case study ${b.clientApproved ? 'published' : 'drafted'}: ${s.title}${s.clientApproved ? '' : ' (awaiting client approval — hidden from public)'}`);
  save();
  json(res,201,{ study: s, public: s.clientApproved });
};
/* ---- onboarding (employees + clients) ---- */
collRoutes(routes, 'employeeOnboardings', { prefix:'eo', resolve: withProgress,
  onCreate(o){ if (!o.steps) o.steps = freshSteps(EMP_STEPS); o.status = o.status || 'in-progress'; o.created = new Date().toISOString().slice(0,10);
    logActivity(`Employee onboarding started: ${o.name} (${o.role||'new hire'})`); } });
collRoutes(routes, 'clientOnboardings', { prefix:'cb', resolve: withProgress,
  onCreate(o){ if (!o.steps) o.steps = freshSteps(CLIENT_STEPS); o.status = o.status || 'in-progress'; o.created = new Date().toISOString().slice(0,10);
    logActivity(`Client onboarding started: ${o.company}`); } });

collRoutes(routes, 'candidates', { prefix:'cd' });
collRoutes(routes, 'vendors', { prefix:'v' });
collRoutes(routes, 'purchaseOrders', { prefix:'po', defaults:{ status:'draft', date:new Date().toISOString().slice(0,10) },
  onCreate(p){ p.number = 'PO-2026-' + String(ctx.db.purchaseOrders.length + 11).padStart(3,'0'); },
  resolve: p => ({ ...p, vendor:(ctx.db.vendors.find(v=>v.id===p.vendorId)||{}).name||'—' }) });

/* ---- marketing ---- */
collRoutes(routes, 'content', { prefix:'ct', defaults:{ status:'draft' } });
routes['POST /api/content/repurpose'] = async (req,res,id) => {
  const c = ctx.db.content.find(c => c.id === id); if (!c) return json(res,404,{error:'Content not found'});
  const r = agents.repurpose(c);
  logActivity(`Content Repurposing Agent turned "${c.title}" into ${r.posts.length} platform posts`); save();
  json(res,200,{ content:c.title, ...r });
};
collRoutes(routes, 'campaigns', { prefix:'cp', defaults:{ status:'planned' } });

/* ---- brand kit & ad manager ---- */
routes['GET /api/brand'] = async (req,res) => {
  const { BRAND } = require(path.join(ROOT, 'assets', 'brand.js'));
  json(res,200,{ taglines: BRAND.taglines, quotes: BRAND.quotes, ctas: BRAND.ctas,
    colors: BRAND.colors, assets: BRAND.assets, voice: BRAND.voice,
    approvedPhotos: ctx.db.gallery.filter(g => g.status === 'approved').length });
};
routes['GET /api/ads/specs'] = async (req,res) => {
  const { AD_PROVIDERS } = require(path.join(ROOT, 'assets', 'brand.js'));
  json(res,200, AD_PROVIDERS);
};
routes['GET /api/ads/keys'] = async (req,res) => {
  const ks = (ctx.db.settings && ctx.db.settings.adKeys) || {};
  json(res,200, Object.fromEntries(Object.entries(ks).map(([k,v]) => [k, { connected:true, fields:Object.keys(v.fields||{}), savedAt:v.savedAt }])));
};
routes['POST /api/ads/keys'] = async (req,res) => {
  const b = await body(req);
  if (!b.provider || typeof b.fields !== 'object') return json(res,400,{ error:'provider + fields required' });
  ctx.db.settings.adKeys = ctx.db.settings.adKeys || {};
  ctx.db.settings.adKeys[b.provider] = { fields: b.fields, savedAt: new Date().toISOString() };
  logActivity(`Ad provider credentials saved: ${b.provider} (${Object.keys(b.fields).length} field(s))`); save();
  json(res,200,{ ok:true, provider:b.provider });
};

/* ---- client experience & admin ---- */
collRoutes(routes, 'tickets', { prefix:'tk', defaults:{ status:'open', priority:'normal', created:new Date().toISOString().slice(0,10) }, resolve: t => ({ ...t, account: acctName(t.accountId) }) });
collRoutes(routes, 'feedback', { prefix:'f', defaults:{ date:new Date().toISOString().slice(0,10) }, resolve: f => ({ ...f, account: acctName(f.accountId) }) });
routes['GET /api/wiki'] = async (req,res) => json(res,200, ctx.db.wiki);
routes['GET /api/policies'] = async (req,res) => json(res,200, ctx.db.policies);
routes['GET /api/approvals'] = async (req,res) => json(res,200, ctx.db.approvals);
routes['POST /api/approvals/decide'] = async (req,res,id) => {
  const a = ctx.db.approvals.find(a => a.id === id); if (!a) return json(res,404,{error:'Approval not found'});
  const b = await body(req); a.status = b.decision === 'reject' ? 'rejected' : 'approved'; a.decidedAt = new Date().toISOString();
  /* purchase approvals — approve = the Procurement Agent places the order and starts tracking */
  if (a.poId) {
    const po = ctx.db.purchaseOrders.find(p => p.id === a.poId);
    if (po && a.status === 'approved' && po.status === 'awaiting-approval') placeOrder(po);
    if (po && a.status === 'rejected') { po.status = 'rejected'; logActivity(`${po.number} rejected — order not placed`); }
  }
  /* affiliate payout approvals — approve = transfer goes out, commissions marked paid */
  if (a.type === 'affiliate-payout' && a.affiliateId) {
    const aff = ctx.db.affiliates.find(x => x.id === a.affiliateId);
    if (aff && a.status === 'approved') payAffiliate(aff, a.amount);
    if (aff && a.status === 'rejected') notifyAffiliate(aff, 'Payout request declined', 'Your payout request was declined by the admin — reply to this email thread or call info@linesandlogos.team for details.');
  }
  /* intro-email approvals — approve = the Outreach Agent sends it and advances the lead */
  if (a.type === 'email' && a.leadId) {
    const lead = ctx.db.leads.find(l => l.id === a.leadId);
    if (lead && a.status === 'approved') {
      sendEmail(lead.email, `Your facility's floors, courts & walls — lasting impressions`, a.detail || '', lead.id);
      lead.stage = 'contacted'; lead.contactedAt = new Date().toISOString();
      const pr = ctx.db.prospects.find(p => p.business === lead.company); if (pr) pr.status = 'emailed';
      logActivity(`Intro email approved & sent to ${lead.company} — stage → contacted`);
    }
    if (lead && a.status === 'rejected') logActivity(`Intro email to ${lead.company} rejected — not sent`);
  }
  /* photo-delivery approvals — approve = approved albums are emailed to the requester */
  if (a.type === 'photo-delivery' && a.photoRequestId) {
    const pr = ctx.db.photoRequests.find(x => x.id === a.photoRequestId);
    if (pr && a.status === 'approved') {
      pr.status = 'sent';
      let photos = ctx.db.gallery.filter(g => g.status === 'approved');
      if (pr.jobId) { const own = photos.filter(g => g.jobId === pr.jobId); if (own.length) photos = own; }
      sendEmail(pr.email, `Lines & Logos — ${pr.interest} (approved albums)`,
        `Hi ${pr.name || 'there'},\n\nAs requested, here are approved photos from recent completed jobs:\n\n` +
        photos.map((g, i) => `${i + 1}. ${g.caption}\n   ${g.url || ('/gallery.html#' + g.id)}`).join('\n\n') +
        `\n\nFull gallery: /gallery.html\n\nHappy to walk your facility anytime — reply here or call info@linesandlogos.team.\n— Lines & Logos`);
      logActivity(`Approved photo album (${photos.length} photos) emailed to ${pr.email}`);
    }
    if (pr && a.status === 'rejected') { pr.status = 'declined'; logActivity(`Photo request from ${pr.email} declined`); }
  }
  logActivity(`Approval ${a.status}: ${a.title}`); save(); json(res,200,a);
};
routes['GET /api/notifications'] = async (req,res) => json(res,200, ctx.db.notifications.slice().reverse());
routes['GET /api/settings'] = async (req,res) => json(res,200, redact(ctx.db.settings));
routes['POST /api/settings'] = async (req,res) => {
  const b = await body(req);
  const deep = (t,src)=>{ for (const k of Object.keys(src)){ if (src[k] && typeof src[k]==='object' && !Array.isArray(src[k]) && t[k] && typeof t[k]==='object' && !Array.isArray(t[k])) deep(t[k],src[k]); else t[k]=src[k]; } };
  deep(ctx.db.settings, stripWritable(b)); save(); logActivity('Settings updated'); json(res,200,redact(ctx.db.settings));
};
routes['GET /api/competitors'] = async (req,res) => json(res,200, ctx.db.competitors);

/* ---- agents console ---- */
const AGENT_CATALOG = [
  { key:'lead-score',   name:'Lead Score Agent',        desc:'Scores leads 0–100 → hot/warm/cold', auto:true },
  { key:'dispatch',     name:'Job Dispatch Agent',      desc:'Matches jobs to contractors by skills' },
  { key:'reminder',     name:'Invoice Reminder Agent',  desc:'Escalating tone based on days overdue' },
  { key:'health',       name:'Health Score Agent',      desc:'Account health + risk summary' },
  { key:'watch',        name:'Competitor Watch Agent',  desc:'Flags competitor pricing & moves' },
  { key:'daily-ops',    name:'Daily Ops Agent',         desc:'Morning brief: jobs, invoices, tasks' },
  { key:'status-email', name:'Job Status Update Agent', desc:'Drafts customer progress emails' },
  { key:'repurpose',    name:'Content Repurposing Agent', desc:'Blog → multi-platform social posts' },
  { key:'competitor',   name:'Competitor Analysis Agent', desc:'Deep-dive competitive impact' },
  { key:'crm',          name:'CRM Manager Agent',       desc:'Post-job surveys, completion invoices, stale-account follow-ups, renewal motions', auto:true },
  { key:'finance-watchdog', name:'Financial Watchdog Agent', desc:'Monitors payments, expenses and payouts for odd behavior; raises alerts', auto:true },
  { key:'pricing',      name:'Pricing & Tax Agent',     desc:'Line-item quotes with location-aware sales tax (QuickBooks-synced when connected)', auto:true },
  { key:'hiring',       name:'Hiring & Onboarding Agent', desc:'Sends new-hire e-sign packets (W-4, I-9, W-9, state forms), stores signed paperwork, auto-schedules the video interview', auto:true },
  { key:'procurement',  name:'Procurement Agent',       desc:'Sources best price + ship date across vendors, drafts POs to Approvals, orders on approval, tracks delivery', auto:true },
  { key:'prospect-scout', name:'Prospect Scout Agent',  desc:'Finds decision-makers at facilities in our territory, verifies POC/email/phone/website, adds them to the pipeline, drafts intro emails for approval', auto:true },
  { key:'social-media', name:'Social Media Manager Agent', desc:'Plans posts from consent-approved gallery photos + the Brand Kit quote library; writes captions, hashtags and suggested times', auto:true },
  { key:'ad-manager',   name:'Ad Manager Agent',       desc:'Generates provider-ready ad copy validated against each platform\'s size/format/text limits; manages campaigns & budgets via connected ad APIs (Meta, Google, TikTok, LinkedIn, X, Pinterest)', auto:true },
  { key:'compliance',   name:'Compliance & State Filings Agent', desc:'Tracks Secretary of State filings — formation, foreign qualifications per work state, annual reports, registered agent renewals — with due-date alerts and per-state filing checklists', auto:true },
  { key:'ap-ar',        name:'AP/AR Agent',             desc:'Works both sides of the ledger — builds the collections queue with escalating dunning actions on overdue invoices, schedules vendor payments by due date, and flags cash-flow pinch where payables outrun receivables', auto:true },
  { key:'logistics',    name:'Logistics & Travel Agent', desc:'Builds trip plans on signed contracts — route, fuel, hotels, per-diem, equipment, materials — holds for admin approval, emails customer + techs with map & directions, queues hotel/per-diem POs, watches email for sick/reschedule/cancel', auto:true },
  { key:'seo',          name:'SEO Agent',               desc:'Audits public pages (titles, meta, headings, alt text, OG), scores the site, applies only admin-approved fixes', auto:true },
  { key:'security',     name:'Security Agent',          desc:'Scans for exposed files, weak creds, stale tokens, missing backups + npm audit CVEs; auto-fixes safe items; drafts white paper + coordinated disclosure held for owner sign-off', auto:true },
  { key:'exit-advisor', name:'Exit & Acquisition Advisor', desc:'Guides owner through selling the company & handing off the app — 6 stages with checklists, resources, and an app-specific handoff track' },
  { key:'self-heal',    name:'Self-Healing Watchdog',   desc:'Verifies data integrity, restores from backup, heals schema, dedupes ids, rescues stuck/failed workflow runs — logs everything to healLog', auto:true },
  { key:'improve',    name:'Continuous Improvement Agent', desc:'Scans SEO, performance, code health, dependencies, GUI defects and accessibility — scores the app, tracks the trend, auto-fixes trivial items, queues the rest for approval', auto:true },
  { key:'scheduling', name:'Scheduling & Acceptance Agent', desc:'Offers jobs to contractors — they accept, counter-propose times, or decline — and the customer approval + contract send is hard-gated on a confirmed crew', auto:true },
  { key:'reputation', name:'Reputation & Disputes Agent', desc:'Handles financial disputes (verify → propose resolution → execute on approval) and monitors BBB/Google/Yelp via email alerts — drafts responses + remediation, auto-responds to low-risk, escalates BBB & high-severity to admin', auto:true },
  { key:'licensing', name:'License & Insurance Agent', desc:'Tracks business licenses, permits & insurance policies with expiry dates — renewal reminders at T-30/T-7/expired, coverage-gap detection, and the cheapest vetted sources for each requirement', auto:true },
  { key:'valuation', name:'Business Valuation Agent', desc:'Monitors P/L, clients, leads, conversion, recurring revenue, employees, machines, inventory and marketing performance — computes live business + app value, a value-readiness score, and an ordered improvement plan with steps, tools and links; generates full markdown valuation reports; branches handoff setup by same-name vs rebrand', auto:true },
  { key:'funding', name:'Documents & Funding Agent', desc:'Generates operating agreement, business plan and pitch deck from live business data; funding playbook (prepare → free advisors → sequence → close); curated grant DB matched to owner/business eligibility, grant draft writing held for admin approval, weekly grant sweep with alerts', auto:true },
  { key:'newsletter', name:'Newsletter Agent', desc:'Manages subscriber list (public signup, token unsubscribe), drafts each issue from seasonal court-care tips + curated sports/facility news + admin announcements, sends on admin approval with open-tracking pixel, pulls news items from email alerts', auto:true },
];
ctx.AGENT_CATALOG = AGENT_CATALOG;
routes['GET /api/agents'] = async (req,res) => json(res,200, AGENT_CATALOG);
routes['POST /api/agents/run'] = async (req,res,key) => {
  const b = await body(req); let out;
  switch (key) {
    case 'lead-score':   out = agents.scoreLead(b); logActivity(`Lead Score Agent scored ${b.name||b.company||'lead'} ${out.score} (${out.tier})`); break;
    case 'dispatch': { const j = ctx.db.jobs.find(j => j.id === b.jobId) || ctx.db.jobs[0]; out = { job: j.title, ...agents.dispatch(j) }; logActivity(`Job Dispatch Agent matched ${out.match?out.match.name:'nobody'} to ${j.title}`); break; }
    case 'reminder': { const i = ctx.db.invoices.find(i => i.id === b.invoiceId) || ctx.db.invoices.find(i => i.status==='overdue') || ctx.db.invoices[0]; out = { invoice: i.number, ...agents.reminder(i) }; logActivity(`Invoice Reminder Agent drafted ${out.tone} reminder for ${i.number}`); break; }
    case 'seo': out = seoAgent.auditSite(ROOT); logActivity(`SEO Agent audited ${out.pages.length} pages — site score ${out.siteScore}`); break;
    case 'security': { const r = await securityAgent.runScan(ROOT, ctx.db, { notify, logActivity }); out = { findings: r.scan.total, autoFixed: r.scan.autoFixed, disclosure: r.disclosure ? r.disclosure.title : null }; break; }
    case 'exit-advisor': { const exitAdvisor2 = require('../lib/exit-advisor'); const t = exitAdvisor2.createTracker(ctx.db.exitTracker && ctx.db.exitTracker[0]); out = { advice: exitAdvisor2.advise(t), progress: exitAdvisor2.computeProgress(t) }; break; }
    case 'logistics': out = { tripPlans: ctx.db.tripPlans.length, pending: ctx.db.tripPlans.filter(p=>p.status==='pending-approval').length }; logActivity(`Logistics Agent: ${out.tripPlans} plan(s), ${out.pending} awaiting approval`); break;
    case 'self-heal': { const sh = require('../lib/selfheal'); out = { actions: sh.healNow({ db: ctx.db, dataFile: DB_FILE, save, logActivity, notify, reload: load, quiet: false }) }; break; }
    case 'improve': { const imp = require('../lib/improve'); const r = await imp.runImprovement(ROOT, ctx.db, { logActivity, notify, save }); out = { overall: r.report.overall, findings: r.report.findings.length, autoFixed: r.applied }; break; }
    case 'scheduling': { out = { openOffers: ctx.db.jobOffers.filter(o=>['offered','countered'].includes(o.status)).length, confirmed: ctx.db.jobOffers.filter(o=>o.status==='accepted').length, needsReassignment: ctx.db.jobs.filter(j=>j.crewStatus==='needs-reassignment').length }; break; }
    case 'reputation': { const rep = require('../lib/reputation'); out = rep.stats(ctx.db); break; }
    case 'licensing': { const lic = require('../lib/licensing'); const s = lic.sweep(ctx.db, { notify, push: pushToRole }); out = { ...lic.summary(ctx.db), nudges: s.nudges }; break; }
    case 'valuation': { const val = require('../lib/valuation'); const d = val.gatherData(ctx.db); const v = val.computeValuation(d, ctx.db); out = { total: v.total, score: v.score, sde: Math.round(d.sde), clients: d.clients, growthPct: d.growthPct }; break; }
    case 'funding': { const f = require('../lib/funding'); const s = f.sweep(ctx.db, { notify, push: pushToRole, save }); out = { matched: s.matched, newEligible: s.newEligible, docs: ctx.db.fundingDocs.length, submissions: ctx.db.grantSubmissions.length }; break; }
    case 'newsletter': { const nl = require('../lib/newsletter'); const found = nl.monitorEmails(ctx.db); if (found) save(); out = { ...nl.stats(ctx.db), newsPulled: found }; break; }
    case 'health':     out = ctx.db.accounts.map(a => ({ account: a.name, ...agents.health(a) })); logActivity('Health Score Agent refreshed all account health scores'); break;
    case 'watch':      out = agents.competitorWatch(); logActivity('Competitor Watch Agent completed market scan'); break;
    case 'daily-ops':  out = agents.dailyBrief(); logActivity('Daily Ops Agent generated morning brief'); break;
    case 'status-email': { const j = ctx.db.jobs.find(j => j.id === b.jobId) || ctx.db.jobs.find(j=>j.status==='in-progress') || ctx.db.jobs[0]; out = agents.jobStatusEmail(j); logActivity(`Job Status Update Agent drafted email for ${j.title}`); break; }
    case 'repurpose': { const c = ctx.db.content.find(c => c.id === b.contentId) || ctx.db.content[0]; out = { content: c.title, ...agents.repurpose(c) }; logActivity(`Content Repurposing Agent repurposed "${c.title}"`); break; }
    case 'competitor': out = agents.competitorAnalysis(b.name); logActivity(`Competitor Analysis Agent completed deep-dive on ${out.profile.name}`); break;
    case 'crm':        out = crmSweep(); break;
    case 'finance-watchdog': out = financeScan(); break;
    case 'pricing':    out = buildQuote(b); logActivity(`Pricing & Tax Agent built ${out.service} quote: $${out.grandTotal.toLocaleString()} incl. ${out.taxRate}% ${out.taxState} tax`); break;
    case 'hiring': {
      /* sweep: any returned packet without an interview gets one scheduled now */
      const made = [];
      ctx.db.hirePackages.filter(p => p.status === 'returned').forEach(p => { const iv = scheduleInterview(p); if (iv) made.push(iv); p.status = 'interview-scheduled'; });
      out = { packetsSent: ctx.db.hirePackages.length, awaitingSignature: ctx.db.hirePackages.filter(p => p.status === 'sent').length,
        returned: ctx.db.hirePackages.filter(p => p.status !== 'sent').length, interviewsJustScheduled: made.length, interviews: ctx.db.interviews };
      logActivity(`Hiring & Onboarding Agent sweep — ${made.length} interview(s) scheduled, ${out.awaitingSignature} packet(s) awaiting signature`);
      break;
    }
    case 'procurement': {
      if (b.items && b.items.length) out = draftProcurement(b.items, { jobId: b.jobId || null, neededBy: b.neededBy || null });
      else if (b.jobId) { const job = ctx.db.jobs.find(j => j.id === b.jobId); if (!job) return json(res,404,{ error:'Job not found' });
        const need = materialsForJob(job); out = { job: job.title, ...need, ...draftProcurement(need.items, { jobId: job.id, neededBy: need.neededBy }) }; }
      else { /* default: every contracted future job + low stock */
        const future = ctx.db.jobs.filter(j => ['quoted','scheduled','in-progress'].includes(j.status));
        const results = future.map(j => ({ job: j.title, ...(() => { const need = materialsForJob(j); return { ...need, ...draftProcurement(need.items, { jobId: j.id, neededBy: need.neededBy }) }; })() }));
        out = { jobsReviewed: future.length, results, delivered: deliverDueShipments() };
      }
      logActivity('Procurement Agent ran sourcing sweep — POs drafted to approvals');
      break;
    }
    case 'prospect-scout': out = prospectScout(b.count || ctx.db.settings.leadGen.dailyCap); break;
    case 'social-media':   out = agents.socialPost(b); logActivity('Social Media Manager Agent drafted a post'); break;
    case 'ad-manager':     out = agents.adCopy(b); logActivity(`Ad Manager Agent generated ${b.provider||'meta'} ad copy`); break;
    case 'compliance':     out = agents.stateFilings(b); logActivity('Compliance & State Filings Agent reviewed entity filings'); break;
    case 'ap-ar':          out = agents.apAr(b); logActivity('AP/AR Agent built the collections & payables queues'); break;
    default: return json(res,404,{ error:'Unknown agent' });
  }
  save(); json(res,200,{ agent: key, ranAt: new Date().toISOString(), result: out });
};

/* ---- cron ---- */
routes['GET /api/cron/daily'] = async (req,res) => {
  careerReminders();
  privacySweep();
  memoryCaptureFromActivity();
  const spendFlags = spendAudit();
  const reviewFlags = spendFlags.filter(a => a.severity === 'review');
  if (reviewFlags.length) notify('admin', 'Spend audit: ' + reviewFlags.length + ' flag(s) to review', reviewFlags.slice(0,5).map(a => a.message).join(' | '));
  seoAudit();
  backupDb('daily');
  const cap = capacity();
  if (cap.overbooked.length) notify('admin', 'Capacity alert: overbooked days', cap.overbooked.map(d => `${d.date} (${d.jobs} jobs > ${cap.crews} crews)`).join(' · '));
  equipmentAlerts();
  if (new Date().getDay() === 1) weeklyMemo();   // Monday morning memo
  if (CRON_SECRET && (req.headers.authorization||'') !== 'Bearer ' + CRON_SECRET) return json(res,401,{error:'Unauthorized'});
  const brief = agents.dailyBrief();
  ctx.db.invoices.filter(i => i.status === 'overdue').forEach(i => {
    const r = agents.reminder(i);
    ctx.db.notifications.push({ id: uid('n'), channel:'email', to: acctName(i.accountId), subject: r.subject, status:'sent', sentAt:new Date().toISOString(), preview:r.body.slice(0,120)+'…' });
  });
  /* Procurement Agent: receive due shipments → inventory, notifications, calendar */
  const delivered = deliverDueShipments();
  /* Today's calendar digest + interview reminders */
  const today = new Date().toISOString().slice(0,10);
  const todays = ctx.db.events.filter(e => (e.at||'').slice(0,10) === today);
  if (todays.length) notify(ctx.db.settings.quotes.approvalEmail, `Today on the calendar: ${todays.length} event(s)`, todays.map(e => e.title).join(' · '), ['in-app']);
  ctx.db.interviews.filter(i => (i.when||'').slice(0,10) === today && i.status === 'scheduled')
    .forEach(iv => notify(ctx.db.settings.quotes.approvalEmail, `Interview today — ${iv.name} (${iv.position})`, `${(iv.when||'').slice(11,16)} CT · ${iv.link}`, ['in-app','email']));
  /* Hiring Agent sweep: returned packets without interviews get scheduled */
  ctx.db.hirePackages.filter(p => p.status === 'returned').forEach(p => { if (scheduleInterview(p)) p.status = 'interview-scheduled'; });
  /* Prospect Scout Agent daily batch (respects dailyCap; emails still need approval unless disabled) */
  if (ctx.db.settings.leadGen.enabled) { const sc = prospectScout(ctx.db.settings.leadGen.dailyCap); if (sc.addedToPipeline) logActivity(`Daily cron: Prospect Scout added ${sc.addedToPipeline} verified lead(s)`); }
  /* Location retention purge (default 90 days) */
  const cutoff = new Date(Date.now() - (ctx.db.settings.tracking.retentionDays || 90) * 864e5).toISOString();
  const before = ctx.db.locations.length;
  ctx.db.locations = ctx.db.locations.filter(l => l.at >= cutoff);
  if (ctx.db.locations.length !== before) logActivity(`Location retention: purged ${before - ctx.db.locations.length} pings older than ${ctx.db.settings.tracking.retentionDays}d`);
  logActivity(`Daily Ops Agent generated morning brief + invoice reminders${delivered.length ? ` · ${delivered.length} shipment(s) received` : ''}`);
  save(); json(res,200,{ ...brief, shipmentsReceived: delivered, todaysEvents: todays.length });
};
routes['GET /api/cron/weekly'] = async (req,res) => {
  if (CRON_SECRET && (req.headers.authorization||'') !== 'Bearer ' + CRON_SECRET) return json(res,401,{error:'Unauthorized'});
  logActivity('Weekly report + competitor watch scan complete'); save();
  json(res,200,{ leads: ctx.db.leads.length, pipeline: ctx.db.jobs.filter(j=>j.status!=='complete').reduce((s,j)=>s+j.value,0), collected: ctx.db.invoices.filter(i=>i.status==='paid').reduce((s,i)=>s+i.amount,0), competitorFlags: agents.competitorWatch().filter(c=>c.flag==='ACT NOW').length, week: new Date().toISOString().slice(0,10) });
};

/* ---- chatbot ---- */
routes['POST /api/chat'] = async (req,res) => {
  const b = await body(req);
  const reply = chatAnswer(b.message);
  const u = auth(req);
  ctx.db.chatLogs.push({ t: new Date().toISOString(), from: u ? u.name : 'unknown', message: b.message || '', reply });
  if (ctx.db.chatLogs.length > 200) ctx.db.chatLogs = ctx.db.chatLogs.slice(-200);
  save();
  json(res,200,{ reply, at: new Date().toISOString() });
};

/* ---- integrations: QuickBooks (tax) + Stripe (account monitoring) ---- */
routes['GET /api/integrations'] = async (req,res) => {
  const I = ctx.db.settings.integrations, q = I.quickbooks || {};
  json(res,200,{
    quickbooks: { configured: quickbooks.configured(), connected: !!q.connected, realmId: q.realmId || '', environment: quickbooks.env(), syncTax: q.syncTax !== false, lastSync: q.lastSync || null,
      mode: !quickbooks.configured() ? 'not-configured' : q.connected ? 'connected' : 'ready-to-connect' },
    stripe: { configured: !!ctx.stripeConfigured(), mode: ctx.stripeConfigured() ? 'live' : 'not-configured', lastSync: (I.stripe || {}).lastSync || null },
    sms: { configured: twilio.configured(), mode: twilio.configured() ? 'twilio' : 'not-configured' },
    taxRates: Object.entries(TAX_RATES).map(([st, t]) => ({ state: st, name: t.name, rate: t.rate })),
  });
};
/* QuickBooks OAuth2: staff requests an authorize URL, Intuit redirects back to the (public, state-verified) callback */
routes['POST /api/integrations/quickbooks/connect'] = async (req,res) => {
  if (!quickbooks.configured()) return json(res,503,{ configured:false, error:'QuickBooks is not configured — set QBO_CLIENT_ID, QBO_CLIENT_SECRET and PUBLIC_URL/QBO_REDIRECT_URI (see README)' });
  json(res,200,{ ok:true, authorizeUrl: quickbooks.authorizeUrl() });
};
routes['GET /api/integrations/quickbooks/callback'] = async (req,res) => {
  const u = new URL(req.url, 'http://x');
  const back = (ok, msg) => { res.writeHead(302, { Location: '/admin.html?qbo=' + (ok ? 'connected' : 'error') + (msg ? '&msg=' + encodeURIComponent(msg) : '') }); res.end(); };
  if (!quickbooks.configured()) return back(false, 'not configured');
  if (!quickbooks.consumeState(u.searchParams.get('state') || '')) return back(false, 'invalid or expired state');
  if (u.searchParams.get('error')) return back(false, u.searchParams.get('error'));
  const code = u.searchParams.get('code'), realm = u.searchParams.get('realmId');
  if (!code || !realm) return back(false, 'missing code');
  try {
    await quickbooks.exchangeCode(ctx.db.settings.integrations.quickbooks, code, realm);
    logActivity(`QuickBooks connected (${quickbooks.env()})`); save(); back(true);
  } catch (e) { logActivity('QuickBooks connect failed: ' + e.message); back(false, 'token exchange failed'); }
};
routes['POST /api/integrations/quickbooks/disconnect'] = async (req,res) => {
  const q = ctx.db.settings.integrations.quickbooks;
  await quickbooks.revoke(q); quickbooks.clear(q);
  logActivity('QuickBooks disconnected'); save(); json(res,200,{ ok:true });
};
routes['POST /api/integrations/quickbooks/sync-taxes'] = async (req,res) => {
  const q = ctx.db.settings.integrations.quickbooks;
  if (!quickbooks.configured()) return json(res,503,{ configured:false, error:'QuickBooks is not configured' });
  if (!q.connected) return json(res,409,{ error:'QuickBooks not connected' });
  try {
    const r = await quickbooks.api(q, 'query?query=' + encodeURIComponent('select * from TaxRate maxresults 200'), save);
    const rates = ((r.QueryResponse || {}).TaxRate || []).map(t => ({ id: t.Id, name: t.Name, rate: Number(t.RateValue) || 0, active: t.Active !== false }));
    q.taxRates = rates; q.lastSync = new Date().toISOString();
    logActivity(`QuickBooks tax sync complete — ${rates.length} tax rates read from QBO`);
    save(); json(res,200,{ ok:true, synced: rates.length, lastSync: q.lastSync, rates });
  } catch (e) {
    if (e.code === 'NOT_CONNECTED') return json(res,409,{ error: e.message });
    json(res,502,{ error: 'QuickBooks: ' + e.message });
  }
};
routes['POST /api/integrations/stripe/connect'] = async (req,res) => {
  if (!ctx.stripeConfigured()) return json(res,503,{ configured:false, error:'Stripe is not configured — set STRIPE_SECRET_KEY (see README)' });
  try {
    const bal = await ctx.stripeApi('GET', '/balance');
    const s = ctx.db.settings.integrations.stripe; s.connected = true; s.lastSync = new Date().toISOString();
    logActivity('Stripe connection verified'); save();
    json(res,200,{ ok:true, livemode: !!bal.livemode });
  } catch (e) { json(res,502,{ error: e.message }); }
};
routes['POST /api/integrations/stripe/disconnect'] = async (req,res) => {
  Object.assign(ctx.db.settings.integrations.stripe, { connected:false });
  logActivity('Stripe disconnected'); save(); json(res,200,{ ok:true });
};
routes['POST /api/sms/test'] = async (req,res) => {
  const b = await body(req);
  if (!twilio.configured()) return json(res,503,{ configured:false, error:'SMS is not configured — set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM (see README)' });
  try { json(res,200,{ ok:true, ...(await twilio.sendSms(b.to, 'Lines & Logos test message')) }); }
  catch (e) { json(res,502,{ error: e.message }); }
};
/* Twilio status callback: verifies X-Twilio-Signature, updates notification delivery status */
routes['POST /api/sms/webhook'] = async (req,res) => {
  const raw = (await ctx.readRaw(req, 64 * 1024)).toString('utf8');
  const params = Object.fromEntries(new URLSearchParams(raw));
  const url = (process.env.PUBLIC_URL || '').replace(/\/$/, '') + '/api/sms/webhook';
  if (!twilio.verifySignature(url, params, req.headers['x-twilio-signature'])) return json(res,403,{ error:'Invalid signature' });
  const n = params.MessageSid && ctx.db.notifications.find(x => x.providerId === params.MessageSid);
  if (n && params.MessageStatus) { n.status = params.MessageStatus; save(); }
  json(res,200,{ ok:true });
};
routes['GET /api/stripe/overview'] = async (req,res) => json(res,200, await stripeOverview());

/* ---- finance: P&L, watchdog alerts, payroll ---- */
routes['GET /api/finance/pnl'] = async (req,res) => json(res,200, computePnl());
routes['GET /api/finance/alerts'] = async (req,res) => json(res,200, ctx.db.financialAlerts);
routes['POST /api/agent/finance/scan'] = async (req,res) => json(res,200, financeScan());
collRoutes(routes, 'payouts', { prefix:'po' });
routes['POST /api/payroll/run'] = async (req,res) => json(res,200, runPayroll());

/* ---- CRM: surveys, follow-ups, sweep ---- */
collRoutes(routes, 'surveys', { prefix:'sv', resolve: s => ({ ...s, account: acctName(s.accountId), job: (ctx.db.jobs.find(j=>j.id===s.jobId)||{}).title || '—' }) });
collRoutes(routes, 'followUps', { prefix:'fu', resolve: f => ({ ...f, account: acctName(f.accountId) }) });
routes['GET /api/crmVisitors'] = async (req,res) => json(res,200, ctx.db.crmVisitors.map(v => ({ ...v, leadId: v.leadId || null })));
routes['POST /api/agent/crm/sweep'] = async (req,res) => json(res,200, crmSweep());

/* ---- public survey (token links from CRM agent emails) ---- */
routes['GET /api/survey'] = async (req,res) => {
  const token = (req.url.split('?')[1]||'').match(/token=([^&]*)/);
  const sv = token && ctx.db.surveys.find(s => s.token === decodeURIComponent(token[1]));
  if (!sv) return json(res,404,{ error:'Survey not found' });
  json(res,200,{ account: acctName(sv.accountId), job: (ctx.db.jobs.find(j=>j.id===sv.jobId)||{}).title || '', status: sv.status });
};
routes['POST /api/survey'] = async (req,res) => {
  const b = await body(req);
  const sv = ctx.db.surveys.find(s => s.token === (b.token||''));
  if (!sv) return json(res,404,{ error:'Survey not found' });
  if (sv.status === 'responded') return json(res,400,{ error:'Survey already completed — thank you!' });
  sv.status = 'responded'; sv.rating = Math.min(5, Math.max(1, +b.rating || 5)); sv.comment = b.comment || ''; sv.respondedAt = new Date().toISOString();
  ctx.db.feedback.push({ id: uid('f'), accountId: sv.accountId, rating: sv.rating, comment: sv.comment || 'Post-job survey response', date: sv.respondedAt.slice(0,10) });
  notify(ctx.db.settings.quotes.approvalEmail, `Survey response — ${acctName(sv.accountId)}: ${sv.rating}★`, sv.comment || '(no comment)', ['in-app']);
  logActivity(`Survey responded: ${acctName(sv.accountId)} rated ${sv.rating}★`);
  save(); json(res,200,{ ok:true });
};

/* ---- public website chat — company Q&A + CRM lead capture (rate-limited) ---- */
const chatRate = new Map();   // session → [timestamps]
function publicBrain(msg){
  const m = (msg||'').toLowerCase();
  const S = ctx.db.settings.company;
  // high-priority intents first — specific before broad
  if (/warrant|guarantee/.test(m))
    return `Every project carries a written workmanship warranty — the exact terms are stated in your signed contract because they vary by surface system. Every job also gets photo documentation at completion and a final walkthrough with you. Full details: legal.html#warranty`;
  if (/walk[\s-]?through|site visit|come (see|look)|book.*(visit|walkthrough)|schedule.*(visit|walkthrough)/.test(m))
    return `I'd love to book a walkthrough for you — tell me your city and preferred day (weekday mornings or afternoons work best), and the team will confirm the exact time within one business day. Recent jobs are in the gallery → /gallery.html`;
  if (/financ|payment plan|pay over|deposit|how do i pay/.test(m))
    return `Payments are staged to project milestones — a deposit to lock your scheduling window, progress draws on larger jobs, and the balance at the final walkthrough. Your written estimate spells out the exact terms for your project, and we're happy to talk through a schedule that fits your budget before you sign anything.`;
  if (/how long|timeline|duration|days|weeks|when can you start|turnaround/.test(m))
    return `Typical timelines: a court restripe is usually a one-day job, and a full gym sand-and-finish typically runs about a week depending on square footage, coats, and cure time. Your written estimate gives exact dates — and we schedule around your calendar (games, graduations, summer windows).`;
  if (/price|cost|quote|estimate|how much/.test(m))
    return `Great question — pricing depends on square footage, service, and your city. The instant quote page gives you a line-item number in about 30 seconds, with the estimated sales tax for your location already included. Want me to have the team email you a written estimate too?`;
  if (/area|where|city|travel|far|location|serve/.test(m))
    return `We're based in Memphis and serve everywhere within a 400-mile radius — Nashville, Atlanta, St. Louis, Kansas City, Indianapolis, Louisville, New Orleans, Birmingham, Little Rock, Tulsa, Jackson, Huntsville, and everywhere in between across TN, MS, AR, AL, MO, KY, LA, and IL. What city is your facility in?`;
  if (/tax/.test(m))
    return `Yes — every quote we issue includes the estimated combined state and local sales tax for the city where the work happens, so the number you see is the number you budget. Final tax is confirmed at invoicing through our QuickBooks integration.`;
  if (/service|do you do|what do you|offer/.test(m))
    return `We do facility branding and athletic surfaces end to end: gym floor refinishing, court restriping, wall wraps & graphics, donors walls, signage & parking-lot striping, and playground surfacing. Lasting impressions for years to come.`;
  if (/warrant|guarantee/.test(m))
    return `Every project carries a written workmanship warranty — the exact terms are stated in your signed contract because they vary by surface system. Every job also gets photo documentation at completion and a final walkthrough with you. Full details: legal.html#warranty`;
  if (/job|career|hiring|work for|apply/.test(m))
    return `We're hiring installers, striping techs, and wrap techs across the whole 400-mile footprint. Leave your info here and I'll have our team send you the application link right away.`;
  if (/who|about|company/.test(m))
    return `${S.name} is a Memphis-based facility branding and athletic surfaces company — gym floors, courts, wall wraps, donors walls, and signage for schools, churches, and parks across the 400-mile service area. Reach us through the instant quote page or ${S.email}.`;
  if (/human|person|call/.test(m))
    return `Absolutely — leave your name and the best number or email, and a real person from our team will reach out within one business day. You can also call ${S.phone} now.`;
  if (/^(hi|hello|hey|good)/.test(m))
    return `Hi there! I'm the ${S.name} assistant. I can answer questions about our services, pricing, service area, or warranty — and I can get a quote started for you right here.`;
  return `Happy to help with that! We handle gym floors, court striping, wall wraps, donors walls, signage, and playground surfacing across a 400-mile radius of Memphis. For exact pricing try quotes.html, or tell me a little about your facility and I'll route you to the right specialist.`;
}
function captureVisitor(session, b){
  let v = ctx.db.crmVisitors.find(v => v.session === session);
  if (!v){ v = { id: uid('cv'), session, name:'', email:'', phone:'', company:'', city:'', firstSeen: new Date().toISOString(), messages: 0 }; ctx.db.crmVisitors.push(v); }
  v.lastSeen = new Date().toISOString(); v.messages++;
  /* explicit fields from the widget form */
  if (b.name) v.name = b.name;
  if (b.email) v.email = b.email;
  if (b.phone) v.phone = b.phone;
  if (b.company) v.company = b.company;
  if (b.city) v.city = b.city;
  /* parse from free text */
  const m = b.message || '';
  const em = m.match(/[\w.+-]+@[\w-]+\.[\w.]{2,}/); if (em && !v.email) v.email = em[0];
  const ph = m.match(/(\+?1?[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/); if (ph && !v.phone) v.phone = ph[0];
  const nm = m.match(/(?:my name is|i'?m|this is)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i); if (nm && !v.name) v.name = nm[1][0].toUpperCase() + nm[1].slice(1);
  const ct = m.match(/\b(Nashville|Atlanta|St\.? Louis|Kansas City|Indianapolis|Louisville|New Orleans|Birmingham|Little Rock|Tulsa|Jackson|Huntsville|Memphis|Tupelo|Jonesboro|Paducah|Chattanooga|Knoxville|Mobile|Baton Rouge|Shreveport|Lexington|Montgomery|Springfield|Evansville|Lafayette)\b/i); if (ct && !v.city) v.city = ct[1];
  return v;
}
function missingInfo(v){ return !v.name ? 'name' : !v.email ? 'email' : null; }
const CHAT_UPLOAD_DIR = path.join(ROOT, 'data', 'chat-uploads');
ctx.CHAT_UPLOAD_DIR = CHAT_UPLOAD_DIR;
const CHAT_UPLOAD_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', pdf: 'application/pdf',
  txt: 'text/plain', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
};
function saveChatAttachment(a, session){
  if (!a || typeof a !== 'object') throw new Error('Invalid attachment');
  const original = String(a.name || 'attachment').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 140);
  const ext = original.toLowerCase().split('.').pop();
  if (!CHAT_UPLOAD_TYPES[ext]) throw new Error('Unsupported file type. Choose an image, PDF, TXT, DOC, or DOCX file.');
  const encoded = String(a.data || '').replace(/^data:[^;]+;base64,/, '');
  if (!encoded || !/^[A-Za-z0-9+/=\s]+$/.test(encoded)) throw new Error('The attachment is empty or invalid.');
  const content = Buffer.from(encoded, 'base64');
  if (!content.length || content.length > 5 * 1024 * 1024) throw new Error('Attachments must be non-empty and no larger than 5 MB.');
  const id = uid('att'), storedName = id + '.' + ext;
  fs.mkdirSync(CHAT_UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(CHAT_UPLOAD_DIR, storedName), content, { flag: 'wx' });
  const item = { id, name: original, type: CHAT_UPLOAD_TYPES[ext], size: content.length,
    file: 'data/chat-uploads/' + storedName, session, createdAt: new Date().toISOString() };
  if (!Array.isArray(ctx.db.chatUploads)) ctx.db.chatUploads = [];
  ctx.db.chatUploads.push(item);
  return item;
}
function privacySweep(){
  const cut = Date.now() - 30 * 86400000;
  if (Array.isArray(ctx.db.chatLogs)) ctx.db.chatLogs = ctx.db.chatLogs.filter(l => new Date(l.t).getTime() > cut);
  if (Array.isArray(ctx.db.chatUploads)){
    const stale = ctx.db.chatUploads.filter(u => new Date(u.at).getTime() <= cut);
    for (const u of stale){ try { fs.unlinkSync(path.join(ROOT, u.path)); } catch {} }
    ctx.db.chatUploads = ctx.db.chatUploads.filter(u => new Date(u.at).getTime() > cut);
  }
}

routes['POST /api/chat-public'] = async (req,res) => {
  const b = await body(req, 8 * 1024 * 1024);
  if (b.__tooLarge) return json(res,413,{error:'Message and attachment are too large. Files must be 5 MB or smaller.'});
  b.message = String(b.message || '').slice(0, 10000).trim();
  if (!b.message && !b.email && !b.attachment) return json(res,400,{error:'Message or attachment required'});
  const session = String(b.session || uid('sess')).slice(0, 64);
  /* rate limit: 20 messages / 10 min / session */
  const nowT = Date.now();
  const hits = (chatRate.get(session) || []).filter(t => nowT - t < 600e3);
  if (hits.length >= 20) return json(res,429,{ error:'Easy there — too many messages. Call us at info@linesandlogos.team and we\'ll help right away.' });
  hits.push(nowT); chatRate.set(session, hits);
  if (chatRate.size > 5000) for (const [k, v] of chatRate) { if (!v.length || nowT - v[v.length-1] > 600e3) chatRate.delete(k); }
  let attachment = null;
  try { if (b.attachment) attachment = saveChatAttachment(b.attachment, session); }
  catch (e) { return json(res,400,{error:e.message}); }
  const v = captureVisitor(session, b);
  /* once we can reach them, land them in the CRM as a scored lead */
  if (v.email && !v.leadId){
    const lead = { id: uid('l'), name: v.name || 'Chat visitor', company: v.company || (v.city ? `Facility in ${v.city}` : 'Website chat'), email: v.email, phone: v.phone,
      city: v.city || '', service: 'General inquiry', source: 'AI chat', stage: 'new' };
    const r = agents.scoreLead(lead); Object.assign(lead, r);
    ctx.db.leads.push(lead); v.leadId = lead.id;
    notify(ctx.db.settings.quotes.approvalEmail, `New chat lead — ${lead.name} (${lead.score}, ${lead.tier})`, `Captured by the website assistant. ${v.email}${v.phone ? ' · ' + v.phone : ''}${v.city ? ' · ' + v.city : ''}`, ['in-app','email']);
    logActivity(`Chat assistant captured CRM lead: ${lead.name} (${lead.email}) — scored ${lead.score}/${lead.tier}`);
  }
  let base = b.message ? publicBrain(b.message)
    : attachment ? `Thanks — I've received ${attachment.name}. A specialist can review it with your inquiry.`
    : `Thanks, ${v.name || 'friend'} — I've got your details!`;

  // --- page-aware flows, walkthrough booking, SMS-consent gating, privacy ---
  const page = String(b.page || '');
  const msg = String(b.message || '');
  if (/walk[\s-]?through|site visit|come (see|look|by)|meet (you|the team|us)|see samples|look at (your|the|our) (gym|floor|court)/i.test(msg)){
    const day = /(tomorrow|today|next week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i.exec(msg);
    const preferred = day ? day[0] : 'flexible';
    ctx.db.followUps.push({ id: uid('fu'), type: 'walkthrough', name: v.name || 'Chat visitor', email: v.email || '', phone: v.phone || '',
      city: v.city || '', preferred, source: 'chat', status: 'queued', createdAt: new Date().toISOString() });
    ctx.db.events.push({ id: uid('ev'), title: `Walkthrough requested: ${v.name || 'Chat visitor'}`, when: new Date(Date.now() + 2*86400000).toISOString() });
    notify('admin', 'Walkthrough requested via chat', `${v.name || 'Chat visitor'}${v.city ? ' (' + v.city + ')' : ''} prefers ${preferred}. Reach out to lock the time.`);
    base = `I'd love to set that up. I've queued a site walkthrough for you${v.city ? ' in ' + v.city : ''} — preferred timing: ${preferred}. The team will confirm the exact time${v.email ? ' by email' : ''}${v.phone ? ' or text' : ''} within one business day. Meanwhile, recent jobs are in the gallery → /gallery.html`;
  } else if (/^\s*(yes|ok|sure|yep|yeah)\b/i.test(msg) && v.smsConsentRequested && !v.smsConsent){
    v.smsConsent = true; v.smsConsentAt = new Date().toISOString();
    base = "You're set — we'll text you updates about this conversation. Say 'stop texts' anytime to opt out.";
  } else if (/text me|send (me )?(a )?text|sms me|message me on my phone/i.test(msg) && !v.smsConsent){
    v.smsConsentRequested = true;
    base = 'Happy to. Just to confirm — may we send text updates about your project to ' + (v.phone ? 'the number you shared' : 'your phone') + '? Reply "yes" to opt in.';
  } else if (/stop texts|unsubscribe texts|opt out/i.test(msg)){
    v.smsConsent = false; v.smsConsentRequested = false;
    base = "Done — you won't get texts from us anymore. Say 'privacy' to learn what we keep and how to delete it.";
  } else if (/privacy|retention|what (data|info).*(keep|store|collect)|delete my|gdpr|ccpa/i.test(msg)){
    base = "Short version: chats and uploads are kept 30 days so we can answer you and improve the assistant, then purged automatically. We never sell personal info. Attachments are deleted with the log window. To delete sooner, email info@linesandlogos.team from the address you chatted with and we'll purge it within 24 hours.";
  } else if (page.includes('careers') && /job|apply|hiring|position|work (for|with)/i.test(msg)){
    base += "\n\nApplying takes about two minutes — resume upload is optional (PDF/DOC/DOCX/TXT, 5MB max), and there's a $500 referral bonus if someone on our crew referred you. Start here: /careers.html — or ask me for a job-site walkthrough first.";
  } else if (page.includes('quotes') && /price|pricing|cost|quote|estimate|how much/i.test(msg)){
    base += "\n\nFastest path: the calculator on this page gives a real ballpark in seconds — set your service and square footage. Prefer a firm number? Ask me for a walkthrough and I'll queue it.";
  }
  const need = missingInfo(v);
  const ask = need === 'name' ? '\n\nBefore I forget — may I have your name so I know who I\'m talking to?'
    : need === 'email' ? `\n\nAnd what's the best email for you, ${v.name.split(' ')[0]}? I'll make sure the right specialist follows up with pricing and next steps.`
    : (!v.phone ? '\n\nOne more thing — a phone number is optional, but it helps if a walkthrough needs scheduling.' : '');
  const messageWithFile = [b.message, attachment ? `[Attachment: ${attachment.name}]` : ''].filter(Boolean).join('\n');
  if (messageWithFile) addInquiry('ai-chat', v.name || 'Chat visitor', v.email || '', messageWithFile, { session, attachmentId: attachment && attachment.id });
  if (!Array.isArray(ctx.db.chats)) ctx.db.chats = [];
  let chat = ctx.db.chats.find(c => c.session === session);
  if (!chat){ chat = { id: uid('ch'), session, messages: [] }; ctx.db.chats.unshift(chat); }
  chat.messages.push({ from:'customer', text:b.message || 'Shared an attachment for the team to review.', attachment: attachment ? { id:attachment.id, name:attachment.name, type:attachment.type, size:attachment.size } : null, at:new Date().toISOString() });
  chat.messages.push({ from:'agent', text:base + ask, at:new Date().toISOString() });
  // AI interaction note: when the visitor's email matches a customer account, log the interaction
  if (v.email){
    const acct = (ctx.db.customerAccounts || []).find(x => x.email.toLowerCase() === String(v.email).toLowerCase());
    if (acct && (!acct.alerts || acct.alerts.aiNotes !== false)){
      const m2 = String(b.message || '');
      const kind = /price|cost|quote|estimate/i.test(m2) ? 'pricing question' : /walk[\s-]?through|site visit|book/i.test(m2) ? 'walkthrough interest' : /warrant|guarantee/i.test(m2) ? 'warranty question' : /job|hiring|apply/i.test(m2) ? 'careers interest' : /privacy|data/i.test(m2) ? 'privacy question' : 'general question';
      addAccountNote(acct, kind + ': "' + m2.slice(0, 90) + '"', 'ai-chat');
    }
  }
  if (attachment){
    notify(ctx.db.settings.quotes.approvalEmail, `New chat attachment — ${attachment.name}`, `Received from public chat session ${session.slice(0,8)}. Attachment ID: ${attachment.id}`, ['in-app']);
    logActivity(`Public chat attachment received: ${attachment.name} (${attachment.size} bytes)`);
  }
  ctx.db.chatLogs.push({ t: new Date().toISOString(), from: 'public:' + session.slice(0,8), message: messageWithFile || '(info form)', reply: base + ask });
  if (ctx.db.chatLogs.length > 200) ctx.db.chatLogs = ctx.db.chatLogs.slice(-200);
  save();
  json(res,200,{ reply: base + ask, session, attachment: attachment ? { id:attachment.id, name:attachment.name, size:attachment.size, type:attachment.type } : null, captured: { name: !!v.name, email: !!v.email, phone: !!v.phone }, inCrm: !!v.leadId });
};

routes['POST /api/payouts/pay'] = async (req,res,id) => {
  const p = payPayout(id);
  if (p.error) return json(res,404,{ error: p.error });
  pushToRole('contractor', 'Payout sent', `${p.employee || 'Your payout'} — $${(+p.amount||0).toLocaleString()} marked paid.`, '/portal.html').catch(() => {});
  json(res,200,p);
};

/* ---- portal ---- */
routes['GET /api/portal/'] = async (req,res,token) => {
  const p = ctx.db.portals.find(p => p.token === token);
  const who = ctx.crewByToken(token);
  if (!p && !who) return json(res,404,{error:'Portal not found'});
  const name = (p && p.name) || who.name;
  const emp = ctx.db.employees.find(e => e.name === name) || (who.id && ctx.db.employees.find(e => e.id === who.id));
  const assignments = ctx.db.jobs.filter(j => j.crew && (j.crew.includes('Crew') || (emp && j.crew === emp.name))).map(j => ({ id: j.id, title:j.title, account:acctName(j.accountId), due:j.due, status:j.status }));
  const empId = (emp && emp.id) || (who && who.id) || null;
  json(res,200,{ name, docs: p ? p.docs : [], assignments,
    shift: { clockedIn: empId ? ctx.isClockedIn(empId) : false },
    tracking: { enabled: ctx.db.settings.tracking.enabled, intervalMin: ctx.db.settings.tracking.intervalMin,
      consent: empId ? (ctx.db.locationConsents || []).some(c => c.employeeId === empId && c.granted) : false } });
};
routes['POST /api/portal/sign'] = async (req,res,token) => {
  const p = ctx.db.portals.find(p => p.token === token); if (!p) return json(res,404,{error:'Portal not found'});
  const { doc, signature } = await body(req);
  const d = p.docs.find(d => d.name === doc); if (!d) return json(res,404,{error:'Document not found'});
  d.signed = true; d.signature = signature; d.signedAt = new Date().toISOString();
  let interview = null;
  if (p.docs.every(d => d.signed)) {
    const e = ctx.db.employees.find(e => e.name === p.name); if (e) e.w9Signed = true;
    /* Hiring Agent: packet returned → store it, schedule the video interview, calendar + admin notification */
    const pkg = ctx.db.hirePackages.find(h => h.portalToken === token);
    if (pkg && pkg.status === 'sent') {
      pkg.status = 'returned'; pkg.returnedAt = new Date().toISOString();
      pkg.signedDocs = p.docs.map(x => ({ name: x.name, signedAt: x.signedAt, signature: x.signature }));   // stored in the database
      interview = scheduleInterview(pkg);
      pkg.status = 'interview-scheduled';
    }
  }
  logActivity(`${p.name} signed ${doc}`); save(); json(res,200,{ ok:true, doc:d.name, signedAt:d.signedAt, packetComplete: p.docs.every(d => d.signed), interview });
};


/* ================= PROSPECT SCOUT AGENT =================
   Sources facility decision-makers from the territory pool, verifies every
   field (POC, email pattern vs website domain, phone format, business-name
   dedupe, website present), promotes qualified ones into the sales pipeline,
   and drafts a CAN-SPAM-compliant intro email that waits in Approvals —
   nothing is sent until an admin approves. */
function verifyProspect(p){
  const checks = [];
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p.email || '');
  checks.push({ name: 'email format', ok: emailOk });
  const dom = (p.email.split('@')[1] || '').toLowerCase();
  const site = (p.website || '').toLowerCase();
  const domainMatch = emailOk && site.includes(dom.split('.').slice(-2).join('.').split('.')[0]);
  checks.push({ name: 'email domain matches website', ok: !!domainMatch });
  const phoneOk = /^\(\d{3}\) \d{3}-\d{4}$/.test(p.phone || '') || /^\+?1?[\d\s()-]{10,}$/.test(p.phone || '');
  checks.push({ name: 'phone format', ok: phoneOk });
  checks.push({ name: 'website present', ok: /^https?:\/\/.+\..+/.test(p.website || '') });
  checks.push({ name: 'point of contact identified', ok: !!(p.poc && p.poc.length > 3) });
  const dupe = ctx.db.leads.some(l => l.company === p.business) || ctx.db.accounts.some(a => a.name === p.business);
  checks.push({ name: 'not already in CRM', ok: !dupe });
  const passed = checks.filter(c => c.ok).length;
  return { checks, confidence: Math.round(passed / checks.length * 100), ok: passed >= checks.length - 1 };
}
function introEmailBody(lead){
  const s = ctx.db.settings.leadGen;
  const albums = ctx.db.gallery.filter(g => g.status === 'approved').slice(0, 3);
  return `Hi ${lead.contact || 'there'},

I'm ${s.fromName} with Lines & Logos — we're the Memphis crew that handles gym floor refinishing, court restriping, wall wraps, donors walls, and signage for schools, churches, and athletic facilities across the Mid-South. Lasting impressions for years to come — and every job is photo-documented end to end.

${lead.company ? `${lead.company} caught my eye — facilities like yours usually juggle 3-4 vendors for this work. ` : ''}If any of your courts, floors, or walls are due for attention this year, I'd love to do a free walkthrough and leave you a fixed, line-item quote within 48 hours — no obligation either way.

Recent work: ${albums.length ? albums.map(g => g.caption).join(' · ') : 'gym refinishes, court restripes, and wall wraps across TN/MS/AR'}

Reply here and I'll send over our before/after photo album, or grab an instant quote: /quotes.html

${s.fromName} · Lines & Logos · ${s.fromEmail} · info@linesandlogos.team

—
${s.physicalAddress}. You're receiving this one-time introduction because your facility matches the organizations we serve. To opt out of any future messages, reply "unsubscribe" or email ${s.fromEmail} with subject "unsubscribe" and you'll be removed immediately.`;
}
function prospectScout(count){
  const out = { reviewed: 0, verified: 0, addedToPipeline: 0, emailsQueued: 0, rejected: [], added: [] };
  const pool = ctx.db.prospects.filter(p => p.status === 'pool').slice(0, count || ctx.db.settings.leadGen.dailyCap);
  for (const p of pool){
    out.reviewed++;
    const v = verifyProspect(p);
    p.verified = v; p.verifiedAt = new Date().toISOString();
    if (!v.ok) { p.status = 'rejected'; out.rejected.push({ business: p.business, failed: v.checks.filter(c => !c.ok).map(c => c.name) }); continue; }
    out.verified++;
    p.status = 'added';
    const lead = { id: uid('l'), name: p.poc, company: p.business, email: p.email, phone: p.phone, city: p.city,
      service: 'General inquiry', source: 'Prospect Scout Agent', stage: 'prospect', createdAt: new Date().toISOString().slice(0,10),
      verified: { confidence: v.confidence, checks: v.checks.map(c => `${c.ok ? '✓' : '✗'} ${c.name}`) } };
    Object.assign(lead, agents.scoreLead(lead));
    ctx.db.leads.push(lead);
    out.addedToPipeline++;
    const bodyText = introEmailBody(lead);
    if (ctx.db.settings.leadGen.requireApprovalToSend){
      ctx.db.approvals.push({ id: uid('apv'), type: 'email', leadId: lead.id,
        title: `Intro email — ${p.business} (${p.poc})`, amount: null, requestedBy: 'Prospect Scout Agent',
        status: 'pending', created: new Date().toISOString().slice(0,10),
        detail: bodyText });
      out.emailsQueued++;
    } else {
      sendEmail(p.email, `Your facility's floors, courts & walls — lasting impressions`, bodyText, lead.id);
      lead.stage = 'contacted'; p.status = 'emailed';
    }
    out.added.push({ business: p.business, score: lead.score, tier: lead.tier, confidence: v.confidence });
  }
  notify(ctx.db.settings.quotes.approvalEmail, `Prospect Scout: ${out.addedToPipeline} verified lead(s), ${out.emailsQueued} intro email(s) await approval`,
    out.added.map(x => `${x.business} — score ${x.score} (${x.tier}), verification ${x.confidence}%`).join('\n') || 'No new territory prospects verified this run.', ['in-app']);
  logActivity(`Prospect Scout Agent: ${out.reviewed} sourced → ${out.verified} verified → ${out.addedToPipeline} in pipeline, ${out.emailsQueued} emails to Approvals`);
  return out;
}


};
