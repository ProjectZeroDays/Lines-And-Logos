/* ai-agents — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const path = require('path');
const crypto = require('crypto');

module.exports = function (ctx) {
const { ROOT, TAX_RATES, acctName, daysOverdue, fireDueReminders, firstName, logActivity, notify, save, sendEmail, taxFor, uid } = ctx;
ctx.chatAnswer = chatAnswer;   // hoisted: visible to modules loaded later
ctx.crmSweep = crmSweep;   // hoisted: visible to modules loaded later
ctx.financeScan = financeScan;   // hoisted: visible to modules loaded later
/* ================= AI AGENTS (9) — deterministic heuristics ================= */
const agents = {
  /* 1 — Lead Score Agent */
  scoreLead(l){
    let s = 50;
    if (/school|district|university|college|academy/i.test(l.company||'')) s += 20;
    if (/church|park|city|municipal/i.test(l.company||'')) s += 8;
    if (/full|facility|campus/i.test(l.service||'')) s += 15;
    if (/gym|court|stripe|wrap|donor/i.test(l.service||'')) s += 6;
    if (l.source === 'Referral') s += 10;
    s += Math.min(10, (l.company||'').length % 11);
    s = Math.max(0, Math.min(100, s));
    const tier = s >= 80 ? 'hot' : s >= 60 ? 'warm' : 'cold';
    const nextStep = tier === 'hot' ? 'Send proposal within 24h'
      : /walk|donor|wrap/i.test(l.service||'') ? 'Schedule walkthrough'
      : tier === 'warm' ? 'Qualify budget & timeline' : 'Send battle card + nurture';
    return { score: s, tier, nextStep };
  },

  /* 2 — Job Dispatch Agent */
  dispatch(job){
    const text = (job.title + ' ' + (job.notes||'')).toLowerCase();
    const ranked = ctx.db.employees
      .filter(e => e.w9Signed)
      .map(e => {
        const hits = (e.skills||[]).filter(k => text.includes(k)).length;
        const load = ctx.db.timeEntries.filter(t => t.employeeId === e.id && new Date(t.date) > new Date(Date.now() - 7*864e5))
                                   .reduce((s,t) => s + t.hours, 0);
        return { employee: e, score: hits * 25 + e.rating * 6 + (e.availability === 'full-time' ? 8 : 0) - load * 0.6 };
      })
      .sort((a,b) => b.score - a.score);
    if (!ranked.length) return { match: null, rationale: 'No dispatchable contractors (W-9 pending).' };
    const best = ranked[0];
    return {
      match: { id: best.employee.id, name: best.employee.name, role: best.employee.role },
      rationale: `${best.employee.name} — ${best.employee.role}, rating ${best.employee.rating}, ${(best.employee.skills||[]).filter(k => text.includes(k)).length || 'general'} skill match${ranked[1] ? `; runner-up ${ranked[1].employee.name}` : ''}.`,
      ranked: ranked.map(r => ({ name: r.employee.name, score: Math.round(r.score) })),
    };
  },

  /* 3 — Invoice Reminder Agent (escalating tone) */
  reminder(inv){
    const days = daysOverdue(inv);
    const tone = days <= 7 ? 'friendly' : days <= 14 ? 'firm' : 'final';
    const acct = acctName(inv.accountId);
    const bodies = {
      friendly: `Hi ${acct.split(' ')[0]} team — a friendly note that invoice ${inv.number} for $${inv.amount.toLocaleString()} came due ${inv.dueDate}. If payment is already on its way, thank you! Otherwise we'd appreciate an update on timing.`,
      firm: `Hello ${acct} — invoice ${inv.number} ($${inv.amount.toLocaleString()}) is now ${days} days past due. Please remit payment this week or contact us to arrange a plan so we can keep your account in good standing.`,
      final: `FINAL NOTICE — ${acct}: invoice ${inv.number} ($${inv.amount.toLocaleString()}) is ${days} days past due. This is our final written reminder before the account is escalated and future work is paused. Please remit immediately or call us today.`,
    };
    return { tone, days, subject: `${tone === 'final' ? 'FINAL NOTICE' : tone === 'firm' ? 'Payment reminder' : 'Friendly reminder'}: Invoice ${inv.number}`, body: bodies[tone] };
  },

  /* 4 — Health Score Agent */
  health(a){
    const notes = [];
    let level = 'green';
    const od = ctx.db.invoices.filter(i => i.accountId === a.id && i.status === 'overdue');
    if (od.length) { level = 'red'; notes.push(`${od.length} overdue invoice(s): ${od.map(i=>i.number).join(', ')}`); }
    const daysToRenewal = a.renewal ? Math.floor((new Date(a.renewal) - Date.now()) / 864e5) : null;
    if (daysToRenewal !== null && daysToRenewal < 45) {
      if (level === 'green') level = 'yellow';
      notes.push(`Renewal in ${daysToRenewal} days — start renewal motion now`);
    }
    const openTickets = ctx.db.tickets.filter(t => t.accountId === a.id && t.status !== 'resolved').length;
    if (openTickets) { if (level === 'green') level = 'yellow'; notes.push(`${openTickets} open support ticket(s)`); }
    const fb = ctx.db.feedback.filter(f => f.accountId === a.id).pop();
    if (fb && fb.rating <= 3) { level = 'red'; notes.push(`Low client rating (${fb.rating}★)`); }
    if (!notes.length) notes.push('Healthy — no overdue invoices, tickets, or renewal risk');
    return { level, notes };
  },

  /* 5 — Competitor Watch Agent */
  competitorWatch(){
    return ctx.db.competitors
      .map(c => ({ ...c, daysAgo: Math.floor((Date.now() - new Date(c.moveDate)) / 864e5) }))
      .sort((a,b) => a.daysAgo - b.daysAgo)
      .map(c => ({ name: c.name, threat: c.threat, move: c.lastMove, pricing: c.pricingNote, daysAgo: c.daysAgo,
                   flag: c.daysAgo <= 7 && c.threat === 'high' ? 'ACT NOW' : c.daysAgo <= 14 ? 'watch' : 'logged' }));
  },

  /* 6 — Daily Ops Agent */
  dailyBrief(){
    fireDueReminders();
    const overdue = ctx.db.invoices.filter(i => i.status === 'overdue');
    return {
      date: new Date().toISOString().slice(0,10),
      jobsToday: ctx.db.jobs.filter(j => j.status === 'in-progress').map(j => ({ title: j.title, crew: j.crew, due: j.due })),
      openQuotes: ctx.db.quotes.filter(q => q.status === 'sent').map(q => ({ number: q.number, account: acctName(q.accountId), amount: q.amount })),
      overdueInvoices: overdue.map(i => ({ number: i.number, account: acctName(i.accountId), amount: i.amount, days: daysOverdue(i), tone: agents.reminder(i).tone })),
      hotLeads: ctx.db.leads.filter(l => l.tier === 'hot').map(l => ({ name: l.name, company: l.company, nextStep: l.nextStep })),
      pendingApprovals: ctx.db.approvals.filter(a => a.status === 'pending').length,
      openTasks: ctx.db.tasks.filter(t => !t.done).map(t => ({ title: t.title, due: t.due, assignee: t.assignee })),
      accountHealth: ctx.db.accounts.map(a => ({ name: a.name, health: agents.health(a).level })),
      generatedAt: new Date().toISOString(),
    };
  },

  /* 7 — Job Status Update Agent */
  jobStatusEmail(job){
    const acct = acctName(job.accountId);
    const pct = job.progress ?? (job.status === 'complete' ? 100 : job.status === 'in-progress' ? 50 : 0);
    const subject = `Update: ${job.title} — ${job.status === 'complete' ? 'complete' : pct + '% complete'}`;
    const body = job.status === 'complete'
      ? `Hi ${acct} team — great news: ${job.title} is complete. ${job.notes || ''} Final walkthrough photos are attached. Thank you for trusting Lines & Logos — lasting impressions for years to come.`
      : `Hi ${acct} team — a quick progress update on ${job.title}. We are ${pct}% complete and on track for ${job.due}. ${job.notes || ''} We'll send the next update at the next milestone. — Lines & Logos`;
    return { to: acct, subject, body };
  },

  /* 8 — Content Repurposing Agent */
  repurpose(item){
    const hook = item.body.split('.')[0] + '.';
    const tag = '#LinesAndLogos #FacilityBranding #AthleticSurfaces #Memphis';
    return { posts: [
      { channel: 'LinkedIn', text: `${hook}\n\n${item.body.split('.').slice(1,3).join('.').trim()}.\n\nLasting Impressions For Years to Come\n${tag}` },
      { channel: 'Instagram', text: `${hook} 🏀✨ Swipe for the transformation.\n${tag}` },
      { channel: 'Facebook', text: `${hook}\n\n${item.title} — read more on the Lines & Logos blog. Serving schools, churches & parks across the Mid-South.` },
      { channel: 'X', text: `${hook} ${tag}` },
    ]};
  },

  /* 8b — Social Media Manager Agent */
  socialPost(b = {}){
    const { BRAND } = require(path.join(ROOT, 'assets', 'brand.js'));
    const approved = ctx.db.gallery.filter(g => g.status === 'approved');
    const photo = b.photoId ? approved.find(g => g.id === b.photoId) : approved[Math.floor(Math.random() * approved.length)];
    const q = BRAND.quotes[Math.floor(Math.random() * BRAND.quotes.length)];
    const cta = BRAND.ctas[Math.floor(Math.random() * BRAND.ctas.length)];
    const tags = '#LinesAndLogos #FacilityBranding #AthleticSurfaces #CourtStriping #Memphis';
    const caption = `"${q.text}"\n\n${photo && photo.caption ? photo.caption + '\n\n' : ''}${cta}.\n${tags}`;
    return { caption, quote: q.text, cta,
      photo: photo ? { id: photo.id, caption: photo.caption, url: photo.url || null, consent: photo.approval || null } : null,
      suggestedTime: ['Tue 9:00 AM', 'Wed 12:30 PM', 'Thu 5:00 PM'][Math.floor(Math.random() * 3)],
      note: photo && !photo.url ? 'Photo is consent-approved but has no image file attached — upload it before posting.' : 'Ready to post.' };
  },

  /* 8c — Ad Manager Agent */
  adCopy(b = {}){
    const { BRAND, AD_PROVIDERS } = require(path.join(ROOT, 'assets', 'brand.js'));
    const p = AD_PROVIDERS.find(x => x.id === b.provider) || AD_PROVIDERS[0];
    const limits = b.limits || p.text || {};
    const hlMax = limits.headline || 40;
    const pool = BRAND.quotes.filter(q => q.text.length <= hlMax);
    const q = (pool.length ? pool : BRAND.quotes)[Math.floor(Math.random() * (pool.length ? pool.length : BRAND.quotes.length))];
    const cta = BRAND.ctas[Math.floor(Math.random() * BRAND.ctas.length)];
    const subMax = limits.description || limits.primary || 125;
    let sub = 'Courts • Painting • Vinyl • Graphics • More. Free walkthrough & quote.';
    if (sub.length > subMax) sub = sub.slice(0, subMax - 1) + '…';
    const size = p.sizes[0];
    return { provider: p.id, headline: q.text, sub, cta: cta.slice(0, 24),
      size: { w: size.w, h: size.h, label: size.label }, formats: p.formats, maxMB: p.maxMB,
      validated: { headlineChars: q.text.length, headlineMax: hlMax, subChars: sub.length, subMax,
        withinLimits: q.text.length <= hlMax && sub.length <= subMax } };
  },

  /* 9 — Competitor Analysis Agent */
  competitorAnalysis(name){
    const c = ctx.db.competitors.find(x => x.name.toLowerCase().includes((name||'').toLowerCase())) || ctx.db.competitors[0];
    const counters = {
      high: ['Counter within 72h with bundled one-contract pricing', 'Arm sales with battle card — emphasize local crew & response time', 'Offer multi-facility discount to in-flight prospects'],
      medium: ['Monitor weekly', 'Differentiate on design services they lack', 'Capture reviews/case studies from shared accounts'],
      low: ['Log and monitor quarterly'],
    };
    return {
      profile: c,
      impact: c.threat === 'high' ? 'Direct overlap on district bids — expect head-to-head on MSCS-scale deals.'
            : c.threat === 'medium' ? 'Partial overlap — they undercut on price but cannot bundle surfaces + branding.'
            : 'Minimal overlap with current pipeline.',
      counters: counters[c.threat] || counters.low,
    };
  },

  /* applicant screening (used by /api/apply) */
  scoreApplicant(b){
    let s = 50;
    if (/hardwood|vinyl|paint|stripe|sanding|finish|wrap/i.test(b.skills||'')) s += 20;
    if (+b.experience >= 3) s += 15;
    if (b.hasTransport) s += 10;
    if (b.hasInsurance) s += 10;
    return Math.min(98, s);
  },

  /* Compliance & State Filings Agent — Secretary of State tracker */
  stateFilings(){
    const ent = ctx.db.settings.entity || {};
    const filings = (ctx.db.filings || []).map(f => ({
      ...f, daysLeft: Math.ceil((new Date(f.dueDate) - Date.now()) / 864e5),
    }));
    const open = filings.filter(f => f.status !== 'filed');
    const overdue  = open.filter(f => f.daysLeft < 0).sort((a,b) => a.daysLeft - b.daysLeft);
    const dueSoon  = open.filter(f => f.daysLeft >= 0 && f.daysLeft <= 45).sort((a,b) => a.daysLeft - b.daysLeft);
    const upcoming = open.filter(f => f.daysLeft > 45).sort((a,b) => a.daysLeft - b.daysLeft);
    const qualified = new Set([ent.formationState, ...(ent.foreignQualified || [])].filter(Boolean));
    const gaps = (ent.operatingStates || []).filter(s => !qualified.has(s));
    const recommendations = [];
    if (overdue.length) recommendations.push({ priority: 'critical',
      text: `${overdue.length} filing(s) overdue — file immediately. Unregistered operation can mean treble back-fees (TN T.C.A. §48-25-102), per-state penalties, and loss of good standing.` });
    gaps.forEach(s => recommendations.push({ priority: 'high',
      text: `Foreign-qualify in ${s}: jobs are booked there but the LLC is not registered with the ${s} Secretary of State. File before work commences — most states bar unregistered foreign LLCs from enforcing contracts in their courts.` }));
    if (dueSoon.length) recommendations.push({ priority: 'medium',
      text: `${dueSoon.length} filing(s) due within 45 days — calendar them and stage the fees now.` });
    if (ent.registeredAgent) recommendations.push({ priority: 'low',
      text: `Registered agent (${ent.registeredAgent.name}) — confirm the address on file is current in every state of qualification; a lapsed agent means missed service of process and default-judgment risk.` });
    recommendations.push({ priority: 'low',
      text: 'Considering Wyoming formation while operating from TN? You would still need TN foreign qualification ($300 min/yr) plus WY annual license tax (min $60) and a WY registered agent (~$125/yr) — double the upkeep unless privacy or asset-protection is the specific goal.' });
    const checklist = open.sort((a,b) => a.daysLeft - b.daysLeft).map(f =>
      `${f.name} (${f.state}) — due ${f.dueDate} · est. fee $${f.fee} · ${f.agency}`);
    return {
      entity: { legalName: ent.legalName, type: ent.entityType, formationState: ent.formationState,
        formationDate: ent.formationDate, qualified: [...qualified], operatingStates: ent.operatingStates || [] },
      counts: { overdue: overdue.length, dueSoon: dueSoon.length, upcoming: upcoming.length, filed: filings.length - open.length },
      overdue, dueSoon, upcoming, recommendations, checklist,
    };
  },

  /* AP/AR Agent — receivables collection queue + payables schedule + cash-flow pinch check */
  apAr(){
    const acct = id => (ctx.db.accounts.find(a => a.id === id) || {}).name || '—';
    const vend = id => (ctx.db.vendors.find(v => v.id === id) || {}).name || '—';
    /* AR: open invoices, dunning cadence per settings */
    const ar = ctx.db.invoices.filter(i => i.status !== 'paid').map(i => {
      const d = Math.floor((Date.now() - new Date(i.dueDate || i.issued)) / 864e5);
      const tone = d < 0 ? 'current' : d <= 7 ? 'friendly' : d <= 14 ? 'firm' : 'final';
      const nextAction = tone === 'current' ? `Due in ${-d}d — no action yet`
        : tone === 'friendly' ? 'Send friendly reminder (Invoice Reminder Agent)'
        : tone === 'firm' ? 'Firm follow-up email + phone call to the facilities director'
        : 'Final notice — escalate: call + final-notice language, hold future scheduling';
      return { number: i.number, account: acct(i.accountId), amount: i.amount, dueDate: i.dueDate,
        daysOverdue: Math.max(0, d), reminders: i.reminders || 0, tone, nextAction };
    }).sort((a,b) => b.daysOverdue - a.daysOverdue);
    /* AP: open purchase orders, net-30 assumption from PO date */
    const ap = ctx.db.purchaseOrders.filter(p => p.status !== 'received').map(p => {
      const assumedDue = new Date(new Date(p.date).getTime() + 30 * 864e5).toISOString().slice(0,10);
      const daysLeft = Math.ceil((new Date(assumedDue) - Date.now()) / 864e5);
      return { number: p.number, vendor: vend(p.vendorId), item: p.item, amount: p.amount, status: p.status,
        assumedDue, daysLeft,
        nextAction: p.status === 'awaiting-approval' ? 'Needs owner approval before the agent can place the order'
          : daysLeft < 0 ? 'Vendor invoice likely waiting — verify receipt & pay'
          : `Pay within ${daysLeft}d (net-30)` };
    }).sort((a,b) => a.daysLeft - b.daysLeft);
    const totals = {
      receivable: ar.reduce((s,i) => s + i.amount, 0),
      overdueAR:  ar.filter(i => i.daysOverdue > 0).reduce((s,i) => s + i.amount, 0),
      payable:    ap.reduce((s,p) => s + p.amount, 0),
      payableNext30: ap.filter(p => p.daysLeft <= 30).reduce((s,p) => s + p.amount, 0),
    };
    const notes = [];
    if (totals.overdueAR) notes.push(`$${totals.overdueAR.toLocaleString()} is past due across ${ar.filter(i=>i.daysOverdue>0).length} invoice(s) — the dunning cadence (friendly ≤7d · firm 8–14d · final 15d+) should be running; every week of delay costs ~2% collectability.`);
    if (totals.payableNext30 > totals.receivable) notes.push(`Cash pinch ahead: $${totals.payableNext30.toLocaleString()} of payables come due within 30 days but open receivables total $${totals.receivable.toLocaleString()} — prioritize collections on the largest overdue invoice before scheduling vendor payments.`);
    if (ap.some(p => p.status === 'awaiting-approval')) notes.push(`${ap.filter(p=>p.status==='awaiting-approval').length} PO(s) sit in awaiting-approval — approving them lets the Procurement Agent lock vendor pricing and ship dates.`);
    if (!notes.length) notes.push('Books are clean — receivables outpace near-term payables and nothing is past due.');
    return { ar, ap, totals, notes };
  },
};
ctx.agents = agents;

/* ================= CHAT ASSISTANT (docked chatbot backend) ================= */
function chatAnswer(msg){
  const m = (msg || '').toLowerCase();
  const money = n => '$' + (+n || 0).toLocaleString();
  if (/^(hi|hello|hey|yo|good (morning|afternoon|evening))\b/.test(m))
    return `Hey ${'there'} — I'm the Lines & Logos assistant. Ask me about overdue invoices, hot leads, today's jobs, onboarding status, open quotes, or say "brief" for the morning summary.`;
  if (/onboard/.test(m)) {
    const e = ctx.db.employeeOnboardings, c = ctx.db.clientOnboardings;
    const line = (o) => { const dn = o.steps.filter(s=>s.done).length; return `  • ${o.name || o.company} — ${dn}/${o.steps.length} steps (${o.status})`; };
    return [ `Employee onboarding (${e.filter(o=>o.status!=='complete').length} active):`,
      ...e.filter(o=>o.status!=='complete').map(line),
      `Client onboarding (${c.filter(o=>o.status!=='complete').length} active):`,
      ...c.filter(o=>o.status!=='complete').map(line),
      'Open the Onboarding page to advance steps or start a new intake.' ].join('\n');
  }
  if (/profit|loss|p&l|margin|spending|spend|net income|expense report/.test(m)) {
    const p = ctx.computePnl();
    return `P&L snapshot:\n  • Revenue collected: ${money(p.revenueTotal)}\n  • Total spending: ${money(p.expensesTotal)} (incl. contractor labor ${money(p.contractorLabor)})\n  • Gross profit: ${money(p.grossProfit)} (${p.grossMarginPct}%)\n  • Net profit: ${money(p.netProfit)} (${p.marginPct}% margin)\n  • Open A/R: ${money(p.openAR)} · Open contractor payouts: ${money(p.openPayouts)}\nCategory detail is on Finance → P&L.`;
  }
  if (/stripe|payout|anomal|fraud|suspicious|alert|odd|unusual/.test(m)) {
    const open = ctx.db.financialAlerts.filter(a => a.status === 'open');
    const pend = ctx.db.payouts.filter(p => p.status === 'pending');
    return `Financial Watchdog: ${open.length} open alert(s).\n` + (open.length ? open.slice(0,5).map(a => `  • [${a.severity}] ${a.title}`).join('\n') + '\n' : '')
      + `Contractor payouts pending: ${pend.length} (${money(pend.reduce((s,p)=>s+p.amount,0))}).\nStripe feed: ${process.env.STRIPE_SECRET_KEY ? 'LIVE' : 'simulated (set STRIPE_SECRET_KEY for live account monitoring)'}. Full detail on Admin → Integrations.`;
  }
  if (/tax/.test(m)) {
    const qb = ctx.db.settings.integrations.quickbooks;
    return `Quotes include location-aware sales tax — the Pricing Agent picks the combined state + local rate from the job city (e.g. TN ${TAX_RATES.TN.rate}%, MS ${TAX_RATES.MS.rate}%, AR ${TAX_RATES.AR.rate}%).\nQuickBooks integration: ${qb.connected ? `CONNECTED (${qb.environment}) — rates synced ${qb.lastSync ? qb.lastSync.slice(0,10) : 'pending'}` : 'not connected — using built-in rate table'}. Final tax is always confirmed by QuickBooks at invoicing.`;
  }
  if (/survey|follow.?up|crm|customer (care|success)|retention/.test(m)) {
    const openF = ctx.db.followUps.filter(f => f.status === 'open');
    const sv = ctx.db.surveys;
    const resp = sv.filter(s => s.status === 'responded');
    return `CRM status:\n  • Surveys: ${sv.length} sent, ${resp.length} responded${resp.length ? ` (avg ${(resp.reduce((s,x)=>s+x.rating,0)/resp.length).toFixed(1)}★)` : ''}\n  • Open follow-ups: ${openF.length}\n` + (openF.length ? openF.slice(0,4).map(f => `  • ${acctName(f.accountId)} — ${f.type}: ${f.note}`).join('\n') + '\n' : '')
      + `Run the CRM Manager Agent on Admin → AI Agents (or say "run crm") to sweep now.`;
  }
  if (/payroll|pay crew|contractor pay|pay contractors/.test(m)) {
    const pend = ctx.db.payouts.filter(p => p.status === 'pending');
    return pend.length ? `Pending contractor payouts:\n` + pend.map(p => `  • ${p.employee} — ${p.hours}h × $${p.rate} = ${money(p.amount)}`).join('\n') + `\nApprove on Admin → Employees.`
      : 'No pending contractor payouts. Run payroll from Admin → Employees to aggregate the last 14 days of time entries.';
  }
  if (/run crm|crm sweep/.test(m)) {
    const r = crmSweep();
    return `CRM sweep complete: ${r.surveysSent} survey(s) sent, ${r.invoicesSent} invoice(s) issued, ${r.followUpsCreated} follow-up(s) queued.\n` + r.details.map(d => '  • ' + d).join('\n');
  }
  if (/run (a )?scan|scan the books|watchdog/.test(m) || (/scan|watchdog/.test(m) && /financ|account|book/.test(m))) {
    const r = financeScan();
    return `Financial Watchdog scan complete — ${r.newAlerts} new alert(s), ${r.openTotal} open total.\n` + r.alerts.map(a => `  • [${a.severity}] ${a.title}`).join('\n');
  }
  if (/overdue|invoice|payment|owe/.test(m)) {
    const od = ctx.db.invoices.filter(i => i.status === 'overdue');
    if (!od.length) return 'No overdue invoices right now — everything past due has been collected.';
    return `${od.length} overdue invoice(s):\n` + od.map(i => `  • ${i.number} — ${acctName(i.accountId)}, ${money(i.amount)}, ${daysOverdue(i)} days late (${agents.reminder(i).tone} tone due)`).join('\n')
      + `\nTotal outstanding: ${money(ctx.db.invoices.filter(i=>i.status!=='paid').reduce((s,i)=>s+i.amount,0))}.`;
  }
  if (/lead|prospect|pipeline|sales/.test(m)) {
    const hot = ctx.db.leads.filter(l => l.tier === 'hot');
    return `Pipeline: ${ctx.db.leads.length} leads, ${hot.length} hot.\n` + hot.map(l => `  • ${l.name} (${l.company}) — ${l.score}, next: ${l.nextStep}`).join('\n')
      + `\nOpen pipeline value: ${money(ctx.db.jobs.filter(j=>j.status!=='complete').reduce((s,j)=>s+j.value,0))}.`;
  }
  if (/job|schedule|crew|today|dispatch/.test(m)) {
    const act = ctx.db.jobs.filter(j => j.status === 'in-progress');
    if (!act.length) return 'No jobs in progress right now. Quote-to-job conversion happens on the Sales page.';
    return `Jobs in progress:\n` + act.map(j => `  • ${j.title} — ${j.crew || 'unassigned'}, due ${j.due}, ${j.progress}%`).join('\n');
  }
  if (/quote|proposal/.test(m)) {
    const open = ctx.db.quotes.filter(q => q.status === 'sent');
    return open.length ? `Open quotes awaiting decision:\n` + open.map(q => `  • ${q.number} — ${q.title}, ${money(q.amount)}, valid until ${q.validUntil}`).join('\n') : 'No open quotes out for decision.';
  }
  if (/approval|approve/.test(m)) {
    const p = ctx.db.approvals.filter(a => a.status === 'pending');
    return p.length ? `${p.length} pending approval(s):\n` + p.map(a => `  • ${a.title} (${money(a.amount)}, requested by ${a.requestedBy})`).join('\n') : 'Nothing waiting on approval.';
  }
  if (/brief|summary|report|morning/.test(m)) {
    const b = agents.dailyBrief();
    return `Daily brief for ${b.date}:\n  • ${b.jobsToday.length} job(s) in progress\n  • ${b.openQuotes.length} open quote(s)\n  • ${b.overdueInvoices.length} overdue invoice(s)\n  • ${b.hotLeads.length} hot lead(s)\n  • ${b.pendingApprovals} pending approval(s)\nFull detail is on the Overview page.`;
  }
  if (/help|what can you|command/.test(m))
    return 'I can answer from live company data. Try:\n  • "overdue invoices"\n  • "hot leads"\n  • "jobs today"\n  • "onboarding status"\n  • "open quotes"\n  • "pending approvals"\n  • "daily brief"\n  • "profit and loss" · "stripe alerts" · "tax rates"\n  • "crm status" · "payroll" · "run crm" · "run scan"';
  return `Here's where things stand: ${ctx.db.leads.filter(l=>l.tier==='hot').length} hot leads, ${ctx.db.jobs.filter(j=>j.status==='in-progress').length} active jobs, ${ctx.db.invoices.filter(i=>i.status==='overdue').length} overdue invoices, ${ctx.db.employeeOnboardings.length + ctx.db.clientOnboardings.length} onboarding tracks. Ask about any of those — or say "help".`;
}

/* ================= CRM MANAGER AGENT =================
 * Sweeps accounts/jobs and does the follow-up work: surveys after completion,
 * invoices for finished work, stale-touchpoint follow-ups, renewal motions. */
function buildInvoiceFromJob(job, opts){
  const acct = ctx.db.accounts.find(a => a.id === job.accountId);
  const t = taxFor(acct ? acct.city : 'Memphis, TN');
  const base = job.value || 0;
  const taxAmount = ctx.db.settings.tax.enabled ? Math.round(base * t.rate / 100) : 0;
  const inv = { id: uid('i'), number: 'L&L-2026-' + String(ctx.db.invoices.length + 1).padStart(3,'0'),
    accountId: job.accountId, jobId: job.id, amount: base + taxAmount,
    subtotal: base, taxState: t.state, taxRate: t.rate, taxAmount,
    status: (opts && opts.draft) ? 'draft' : 'sent',
    issued: new Date().toISOString().slice(0,10),
    dueDate: new Date(Date.now() + (ctx.db.settings.invoiceTermsDays||30)*864e5).toISOString().slice(0,10), reminders: 0 };
  ctx.db.invoices.push(inv);
  return inv;
}
function sendSurveyForJob(job){
  const acct = ctx.db.accounts.find(a => a.id === job.accountId);
  const contact = ctx.db.contacts.find(c => c.accountId === job.accountId && c.decisionMaker) || ctx.db.contacts.find(c => c.accountId === job.accountId);
  const sv = { id: uid('sv'), token: crypto.randomBytes(12).toString('hex'), accountId: job.accountId, jobId: job.id,
    sentAt: new Date().toISOString(), status: 'sent', rating: null, comment: '' };
  ctx.db.surveys.push(sv);
  const link = `/survey.html?token=${sv.token}`;
  if (contact && contact.email) sendEmail(contact.email, `How did we do? — ${job.title}`,
    `Hi ${firstName(contact.name)},\n\n${job.title} is wrapped up. Would you take 60 seconds to rate the work? Your feedback goes straight to the owner.\n\n${link}\n\n— ${ctx.db.settings.company.name} CRM Agent`);
  logActivity(`CRM Agent sent post-job survey for ${job.title} (${acct ? acct.name : 'account'})`);
  return sv;
}
function crmSweep(){
  const out = { surveysSent: 0, invoicesSent: 0, followUpsCreated: 0, details: [] };
  const now = Date.now();
  for (const job of ctx.db.jobs.filter(j => j.status === 'complete')){
    // 1) post-job survey
    if (ctx.db.settings.crm.autoSurvey && !ctx.db.surveys.some(s => s.jobId === job.id)){
      sendSurveyForJob(job); out.surveysSent++;
      out.details.push(`Survey sent — ${job.title}`);
    }
    // 2) invoice for completed work with none
    if (ctx.db.settings.crm.autoInvoiceOnComplete && !ctx.db.invoices.some(i => i.jobId === job.id) && job.value){
      const inv = buildInvoiceFromJob(job);
      const contact = ctx.db.contacts.find(c => c.accountId === job.accountId && c.decisionMaker) || ctx.db.contacts.find(c => c.accountId === job.accountId);
      if (contact && contact.email) sendEmail(contact.email, `Invoice ${inv.number} — ${job.title}`,
        `Hi ${firstName(contact.name)},\n\nThank you for working with ${ctx.db.settings.company.name}. Invoice ${inv.number} is attached:\n\n• Work completed: $${inv.subtotal.toLocaleString()}\n• ${inv.taxStateName || 'Sales'} sales tax (${inv.taxRate}%): $${inv.taxAmount.toLocaleString()}\n• Total due: $${inv.amount.toLocaleString()} — net ${ctx.db.settings.invoiceTermsDays||30}\n\n— ${ctx.db.settings.company.name} CRM Agent`);
      logActivity(`CRM Agent issued invoice ${inv.number} for completed job ${job.title} ($${inv.amount.toLocaleString()} incl. ${inv.taxRate}% ${inv.taxState} tax)`);
      out.invoicesSent++; out.details.push(`Invoice ${inv.number} sent — ${job.title} ($${inv.amount.toLocaleString()})`);
    }
  }
  // 3) stale relationships → follow-up queue
  const staleAfter = ctx.db.settings.crm.followUpDays * 864e5;
  for (const acct of ctx.db.accounts){
    const lastTouch = Math.max(0, ...ctx.db.notifications.filter(n => acct.name && (n.to||'').includes(acct.name.split(' ')[0])).map(n => new Date(n.sentAt).getTime()),
      ...ctx.db.feedback.filter(f => f.accountId === acct.id).map(f => new Date(f.date).getTime()));
    const renewalDays = acct.renewal ? Math.floor((new Date(acct.renewal) - now) / 864e5) : null;
    const open = ctx.db.followUps.find(f => f.accountId === acct.id && f.status === 'open');
    if (!open && renewalDays !== null && renewalDays <= ctx.db.settings.crm.renewalWindowDays){
      ctx.db.followUps.push({ id: uid('fu'), accountId: acct.id, type: 'renewal', status: 'open',
        note: `Renewal in ${renewalDays} days — ${acct.goal || 'start renewal motion'}`, due: new Date(now + 3*864e5).toISOString().slice(0,10), createdAt: new Date().toISOString() });
      out.followUpsCreated++; out.details.push(`Renewal follow-up — ${acct.name} (${renewalDays}d)`);
    } else if (!open && lastTouch && (now - lastTouch) > staleAfter){
      ctx.db.followUps.push({ id: uid('fu'), accountId: acct.id, type: 'touchbase', status: 'open',
        note: `No contact in ${Math.floor((now - lastTouch)/864e5)} days — check in`, due: new Date(now + 2*864e5).toISOString().slice(0,10), createdAt: new Date().toISOString() });
      out.followUpsCreated++; out.details.push(`Follow-up queued — ${acct.name}`);
    }
  }
  logActivity(`CRM Agent sweep: ${out.surveysSent} survey(s), ${out.invoicesSent} invoice(s), ${out.followUpsCreated} follow-up(s)`);
  save();
  return out;
}

/* ================= FINANCIAL WATCHDOG AGENT =================
 * Scans payments/expenses/payouts for odd behavior; raises alerts + notifications. */
function financeScan(){
  const alerts = [];
  const push = (severity, kind, title, detail) => {
    if (ctx.db.financialAlerts.some(a => a.title === title && a.status === 'open')) return;
    const a = { id: uid('fa'), severity, kind, title, detail, status: 'open', at: new Date().toISOString() };
    ctx.db.financialAlerts.unshift(a); alerts.push(a);
    notify(ctx.db.settings.quotes.approvalEmail, `⚠ Financial Watchdog: ${title}`, detail, ['in-app','email']);
    logActivity(`Financial Watchdog alert (${severity}): ${title}`);
  };
  // 1) unusually large payment vs median
  const pays = ctx.db.payments.map(p => p.amount).sort((a,b) => a-b);
  const median = pays.length ? pays[Math.floor(pays.length/2)] : 0;
  for (const p of ctx.db.payments) if (median && p.amount > median * 2.5)
    push('high', 'charge', `Unusually large payment — $${p.amount.toLocaleString()}`,
      `Payment ${p.id} (${p.method||'unknown method'}) is ${(p.amount/median).toFixed(1)}× the median payment ($${median.toLocaleString()}). Verify with the bank feed before reconciling.`);
  // 2) possible duplicate payments (same invoice, same amount, within 48h)
  for (let i = 0; i < ctx.db.payments.length; i++) for (let j = i+1; j < ctx.db.payments.length; j++){
    const a = ctx.db.payments[i], b = ctx.db.payments[j];
    if (a.invoiceId === b.invoiceId && a.amount === b.amount && Math.abs(new Date(a.date) - new Date(b.date)) < 2*864e5)
      push('high', 'duplicate', `Possible duplicate payment — $${a.amount.toLocaleString()} on ${(ctx.db.invoices.find(x=>x.id===a.invoiceId)||{}).number || a.invoiceId}`,
        `Two identical payments (${a.id}, ${b.id}) posted within 48 hours. Confirm whether one should be refunded.`);
  }
  // 3) expense spike vs category average
  const cats = {};
  ctx.db.expenses.forEach(x => (cats[x.category] = cats[x.category] || []).push(x.amount));
  for (const x of ctx.db.expenses){
    const arr = cats[x.category] || [];
    const avg = arr.reduce((s,v)=>s+v,0) / Math.max(1, arr.length);
    if (arr.length >= 2 && x.amount > avg * 2)
      push('medium', 'expense', `Expense spike — ${x.category} $${x.amount.toLocaleString()}`,
        `${x.vendor || 'Unknown vendor'} charge "${x.note || '—'}" is ${(x.amount/avg).toFixed(1)}× the ${x.category} average ($${Math.round(avg).toLocaleString()}). Review the PO and receipt.`);
  }
  // 4) stalled payouts to contractors
  for (const po of ctx.db.payouts.filter(p => p.status === 'pending'))
    if (Date.now() - new Date(po.createdAt).getTime() > 5*864e5)
      push('medium', 'payout', `Contractor payout stalled — ${po.employee}`,
        `$${po.amount.toLocaleString()} has been pending since ${po.createdAt.slice(0,10)}. Pay or cancel to keep crew trust.`);
  // 5) collections risk
  for (const inv of ctx.db.invoices.filter(i => i.status === 'overdue' && daysOverdue(i) > 15))
    push('high', 'collections', `Collections risk — ${inv.number} (${daysOverdue(inv)}d overdue)`,
      `$${inv.amount.toLocaleString()} from ${acctName(inv.accountId)} is more than 15 days past due. Final-notice cadence is due; consider pausing new work.`);
  save();
  return { newAlerts: alerts.length, alerts, openTotal: ctx.db.financialAlerts.filter(a => a.status === 'open').length };
}


};
