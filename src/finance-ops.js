/* finance-ops — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const crypto = require('crypto');

module.exports = function (ctx) {
const { CONSUMPTION, DB_FILE, ROOT, SERVICES, STAFF, addEvent, auth, body, firstName, gate, json, load, logActivity, notify, pushToRole, save, sendEmail, stateFromCity, txItem, uid } = ctx;
ctx.computePnl = computePnl;   // hoisted: visible to modules loaded later
ctx.stripeOverview = stripeOverview;   // hoisted: visible to modules loaded later
ctx.runPayroll = runPayroll;   // hoisted: visible to modules loaded later
ctx.payPayout = payPayout;   // hoisted: visible to modules loaded later
ctx.affByCode = affByCode;   // hoisted: visible to modules loaded later
ctx.affByToken = affByToken;   // hoisted: visible to modules loaded later
ctx.affPct = affPct;   // hoisted: visible to modules loaded later
ctx.affLedger = affLedger;   // hoisted: visible to modules loaded later
ctx.notifyAffiliate = notifyAffiliate;   // hoisted: visible to modules loaded later
ctx.creditAffiliate = creditAffiliate;   // hoisted: visible to modules loaded later
ctx.requestAffiliatePayout = requestAffiliatePayout;   // hoisted: visible to modules loaded later
ctx.payAffiliate = payAffiliate;   // hoisted: visible to modules loaded later
ctx.sendHirePackage = sendHirePackage;   // hoisted: visible to modules loaded later
ctx.scheduleInterview = scheduleInterview;   // hoisted: visible to modules loaded later
ctx.draftProcurement = draftProcurement;   // hoisted: visible to modules loaded later
ctx.placeOrder = placeOrder;   // hoisted: visible to modules loaded later
ctx.deliverDueShipments = deliverDueShipments;   // hoisted: visible to modules loaded later
ctx.materialsForJob = materialsForJob;   // hoisted: visible to modules loaded later
ctx.collRoutes = collRoutes;   // hoisted: visible to modules loaded later
/* hoisted here (used while modules load) */
function collRoutes(routes, coll, opts = {}){
  routes[`GET /api/${coll}`] = async (req,res) => {
    let rows = ctx.db[coll] || [];
    if (opts.resolve) rows = rows.map(opts.resolve);
    json(res, 200, rows);
  };
  routes[`POST /api/${coll}`] = async (req,res) => {
    const b = await body(req);
    const item = { id: uid(opts.prefix || coll.slice(0,2)), ...(opts.defaults||{}), ...b };
    if (opts.onCreate) opts.onCreate(item);
    ctx.db[coll].push(item); save(); json(res, 201, opts.resolve ? opts.resolve(item) : item);
  };
}
/* ================= P&L + STRIPE MONITOR + PAYROLL ================= */
function computePnl(){
  const paidInvoices = ctx.db.invoices.filter(i => i.status === 'paid');
  const revenueTotal = ctx.db.revenue.reduce((s,r) => s + r.amount, 0) + paidInvoices.reduce((s,i) => s + i.amount, 0);
  const contractorLabor = ctx.db.payouts.filter(p => p.status === 'paid').reduce((s,p) => s + p.amount, 0);
  const byCat = {};
  ctx.db.expenses.forEach(x => byCat[x.category] = (byCat[x.category] || 0) + x.amount);
  /* paid payouts are already in byCat as Payroll expense rows (see payPayout) — do not double count */
  const expensesTotal = Object.values(byCat).reduce((s,v) => s + v, 0);
  const cogs = (byCat['Materials'] || 0) + (byCat['Equipment'] || 0) + contractorLabor;
  const grossProfit = revenueTotal - cogs;
  const netProfit = revenueTotal - expensesTotal;
  /* monthly series — last 6 calendar months */
  const months = [];
  for (let k = 5; k >= 0; k--){
    const dt = new Date(); dt.setDate(1); dt.setMonth(dt.getMonth() - k);
    const key = dt.toISOString().slice(0,7);
    const rev = ctx.db.revenue.filter(r => (r.date||'').startsWith(key)).reduce((s,r) => s + r.amount, 0)
      + paidInvoices.filter(i => (i.paidDate||'').startsWith(key)).reduce((s,i) => s + i.amount, 0);
    const exp = ctx.db.expenses.filter(x => (x.date||'').startsWith(key)).reduce((s,x) => s + x.amount, 0)
      + ctx.db.payouts.filter(p => p.status === 'paid' && (p.paidAt||'').startsWith(key)).reduce((s,p) => s + p.amount, 0);
    months.push({ month: key, revenue: rev, expenses: exp, net: rev - exp });
  }
  return { revenueTotal, expensesTotal, contractorLabor, cogs, grossProfit, netProfit,
    marginPct: revenueTotal ? Math.round(netProfit / revenueTotal * 100) : 0,
    grossMarginPct: revenueTotal ? Math.round(grossProfit / revenueTotal * 100) : 0,
    byCategory: byCat, months, openAR: ctx.db.invoices.filter(i => i.status !== 'paid').reduce((s,i) => s + i.amount, 0),
    openPayouts: ctx.db.payouts.filter(p => p.status === 'pending').reduce((s,p) => s + p.amount, 0) };
}

/* Stripe account overview — live via Stripe API when STRIPE_SECRET_KEY is set, otherwise a
 * faithful simulation built from local invoices/payments/payouts (labeled as such). */
function httpsGetJson(url, headers){
  return new Promise((resolve, reject) => {
    const mod = require(url.startsWith('https') ? 'https' : 'http');
    mod.get(url, { headers }, (r) => { let s=''; r.on('data', c => s += c); r.on('end', () => { try { resolve(JSON.parse(s)); } catch(e){ reject(e); } }); }).on('error', reject);
  });
}
async function stripeOverview(){
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (key) {
    try {
      const authH = { Authorization: 'Bearer ' + key };
      const [bal, charges, payoutsR] = await Promise.all([
        httpsGetJson('https://api.stripe.com/v1/balance', authH),
        httpsGetJson('https://api.stripe.com/v1/charges?limit=10', authH),
        httpsGetJson('https://api.stripe.com/v1/payouts?limit=10', authH),
      ]);
      return { source: 'stripe-live', balance: bal, charges: charges.data || [], payouts: payoutsR.data || [] };
    } catch (e) { return { source: 'stripe-error', error: e.message }; }
  }
  const collected = ctx.db.payments.reduce((s,p) => s + p.amount, 0);
  const paidOut = ctx.db.payouts.filter(p => p.status === 'paid').reduce((s,p) => s + p.amount, 0);
  return {
    source: 'simulated',
    balance: { available: collected - paidOut, pending: ctx.db.invoices.filter(i=>i.status==='sent').reduce((s,i)=>s+i.amount,0), currency: 'usd' },
    charges: ctx.db.payments.slice().reverse().slice(0,10).map(p => ({ id: p.id, amount: p.amount, status: 'succeeded', method: p.method, created: p.date, invoice: (ctx.db.invoices.find(i=>i.id===p.invoiceId)||{}).number || '—' })),
    payouts: ctx.db.payouts.slice().reverse().slice(0,10),
    disputes: [],
    note: 'Simulated from local books — set STRIPE_SECRET_KEY to switch to the live Stripe account feed.',
  };
}

/* contractor payroll — aggregates time entries into payout rows */
function runPayroll(){
  const sum = ctx.payrollSummary();
  const notReady = sum.rows.filter(r => r.hours > 0 && !r.ready);
  if (notReady.length) return { error: 'Hours approval required first', notReady: notReady.map(r => r.employee) };
  const made = [];
  for (const r of sum.rows.filter(r => r.hours > 0)){
    const p = { id: uid('po'), employeeId: r.employeeId, employee: r.employee, hours: r.hours,
      regular: r.regular, overtime: r.overtime, rate: r.rate, amount: r.amount,
      periodStart: sum.periodStart, periodEnd: sum.periodEnd,
      onsiteMin: r.onsiteTodayMin, trackedMin: r.trackedTodayMin,
      status: 'pending', createdAt: new Date().toISOString(), method: 'Stripe transfer (simulated)' };
    ctx.db.payouts.push(p);
    ctx.db.timeEntries.filter(t => t.employeeId === r.employeeId && t.date >= sum.periodStart && !t.paidOut)
      .forEach(t => t.paidOut = p.id);
    made.push(p);
    logActivity(`Payroll: ${p.employee} — ${p.regular}h reg + ${p.overtime}h OT × $${p.rate} = $${p.amount.toLocaleString()} (pending)`);
  }
  const run = { id: uid('pr'), periodStart: sum.periodStart, periodEnd: sum.periodEnd,
    rows: sum.rows.map(r => ({ employeeId: r.employeeId, employee: r.employee, hours: r.hours, regular: r.regular,
      overtime: r.overtime, rate: r.rate, amount: r.amount, ready: r.ready })),
    total: sum.rows.reduce((t, r) => t + r.amount, 0), createdAt: new Date().toISOString(), payoutIds: made.map(p => p.id) };
  ctx.db.payrollRuns.push(run);
  save();
  return { ok: true, run, created: made.length, payouts: made };
}
function payPayout(id){
  const p = ctx.db.payouts.find(p => p.id === id); if (!p) return { error: 'Payout not found' };
  if (p.status === 'paid') return { error: 'Already paid' };
  p.status = 'paid'; p.paidAt = new Date().toISOString();
  p.transferRef = 'tr_sim_' + crypto.randomBytes(6).toString('hex');
  ctx.db.expenses.push({ id: uid('x'), date: p.paidAt.slice(0,10), category: 'Payroll', vendor: p.employee, amount: p.amount, note: `Contractor payout ${p.id} (${p.hours}h)` });
  notify(ctx.db.settings.quotes.approvalEmail, `Payout sent — ${p.employee}`, `$${p.amount.toLocaleString()} transferred (${p.transferRef}). Logged as Payroll expense.`, ['in-app']);
  logActivity(`Payout paid: ${p.employee} $${p.amount.toLocaleString()} (${p.transferRef})`);
  save();
  return p;
}

/* ================= AFFILIATE PROGRAM ================= */
function affByCode(code){ return ctx.db.affiliates.find(a => a.code === String(code||'').toUpperCase()); }
function affByToken(tok){ return ctx.db.affiliates.find(a => a.token === tok); }
function affPct(a){ return a.pct || (ctx.db.settings.affiliate.tiers && ctx.db.settings.affiliate.tiers[a.type]) || ctx.db.settings.affiliate.defaultPct; }
function affLedger(id){
  const cs = ctx.db.commissions.filter(c => c.affiliateId === id);
  return {
    pending:   cs.filter(c => c.status === 'pending').reduce((s,c) => s + c.amount, 0),
    approved:  cs.filter(c => c.status === 'approved').reduce((s,c) => s + c.amount, 0),
    paid:      cs.filter(c => c.status === 'paid').reduce((s,c) => s + c.amount, 0),
    count: cs.length,
  };
}
function notifyAffiliate(aff, subject, preview){
  ctx.db.notifications.push({ id: uid('n'), channel: 'in-app', to: 'affiliate:' + aff.token, subject, status: 'sent', sentAt: new Date().toISOString(), preview });
  pushToRole('affiliate', subject, String(preview).slice(0, 160), '/affiliate.html').catch(() => {});
}
/* credit the affiliate once per job / invoice when revenue is earned */
function creditAffiliate({ job, invoice }){
  const acct = job ? ctx.db.accounts.find(a => a.id === job.accountId) : ctx.db.accounts.find(a => a.id === invoice.accountId);
  const code = (job && job.affiliateCode) || (invoice && invoice.affiliateCode) || (acct && acct.affiliateCode);
  const aff = code && affByCode(code);
  if (!aff || aff.status !== 'active') return null;
  const key = job ? 'jobId' : 'invoiceId';
  const refId = job ? job.id : invoice.id;
  if (ctx.db.commissions.some(c => c.affiliateId === aff.id && c[key] === refId)) return null;   // already credited
  const basis = job ? job.value : invoice.amount;
  const pct = affPct(aff);
  const c = { id: uid('cm'), affiliateId: aff.id, jobId: job ? job.id : null, invoiceId: invoice ? invoice.id : null,
    title: (job && job.title) || ('Invoice ' + invoice.number), basis, pct, amount: Math.round(basis * pct / 100),
    status: 'pending', createdAt: new Date().toISOString() };
  ctx.db.commissions.push(c);
  notify(ctx.db.settings.quotes.approvalEmail, `Affiliate commission earned — ${aff.name}`, `${aff.name} earned $${c.amount.toLocaleString()} (${pct}% of $${basis.toLocaleString()}) on ${c.title}.`, ['in-app']);
  notifyAffiliate(aff, `Commission earned: $${c.amount.toLocaleString()}`, `${pct}% of ${c.title} — pending until payout approval.`);
  logActivity(`Affiliate: ${aff.name} credited $${c.amount.toLocaleString()} (${pct}%) for ${c.title}`);
  return c;
}
function requestAffiliatePayout(aff){
  const l = affLedger(aff.id);
  const payable = l.pending + l.approved;
  if (payable < (ctx.db.settings.affiliate.minPayout || 50)) return { error: `Minimum payout is $${ctx.db.settings.affiliate.minPayout || 50} — current payable balance is $${payable.toLocaleString()}.` };
  if (ctx.db.approvals.some(a => a.type === 'affiliate-payout' && a.affiliateId === aff.id && a.status === 'pending')) return { error: 'A payout request is already awaiting admin approval.' };
  const ap = { id: uid('apv'), type: 'affiliate-payout', affiliateId: aff.id, title: `Affiliate payout — ${aff.name}`, amount: payable,
    requestedBy: aff.name + ' (affiliate)', status: 'pending', created: new Date().toISOString().slice(0,10),
    detail: `Pays ${l.count ? 'all open commissions' : ''} to ${aff.payoutMethod || 'account on file'}.` };
  ctx.db.approvals.push(ap);
  notify(ctx.db.settings.quotes.approvalEmail, `Approval needed: affiliate payout — ${aff.name}`, `${aff.name} requested $${payable.toLocaleString()}. Approve in Agents & Admin → Approvals.`, ['in-app','email']);
  notifyAffiliate(aff, 'Payout requested', `$${payable.toLocaleString()} is awaiting admin approval — payouts run ${ctx.db.settings.affiliate.payoutDays}.`);
  logActivity(`Affiliate payout requested: ${aff.name} $${payable.toLocaleString()}`);
  save();
  return { ok: true, approval: ap };
}
function payAffiliate(aff, amount){
  ctx.db.commissions.filter(c => c.affiliateId === aff.id && ['pending','approved'].includes(c.status))
    .forEach(c => { c.status = 'paid'; c.paidAt = new Date().toISOString(); });
  const ref = 'tr_aff_' + crypto.randomBytes(6).toString('hex');
  ctx.db.payouts.push({ id: uid('po'), employeeId: null, employee: aff.name + ' (affiliate)', hours: 0, rate: 0, amount,
    periodStart: '', periodEnd: new Date().toISOString().slice(0,10), status: 'paid', paidAt: new Date().toISOString(), method: 'Stripe transfer (simulated)', transferRef: ref });
  ctx.db.expenses.push({ id: uid('x'), date: new Date().toISOString().slice(0,10), category: 'Affiliate commission', vendor: aff.name, amount, note: 'Affiliate payout ' + ref });
  notifyAffiliate(aff, `Payout sent: $${amount.toLocaleString()}`, `Transfer ${ref} to ${aff.payoutMethod || 'your account on file'}. Thank you for promoting Lines & Logos!`);
  notify(ctx.db.settings.quotes.approvalEmail, `Affiliate payout sent — ${aff.name}`, `$${amount.toLocaleString()} (${ref}). Logged as Affiliate commission expense.`, ['in-app']);
  logActivity(`Affiliate payout paid: ${aff.name} $${amount.toLocaleString()} (${ref})`);
}

/* ================= HIRING & ONBOARDING AGENT ================= */
const STATE_HIRE_FORMS = {
  TN: 'TN New-Hire Reporting Form', MS: 'MS New-Hire Report + Form 89-350 (state withholding)',
  AR: 'AR New-Hire Report + AR4EC', AL: 'AL New-Hire Report + Form A-4', MO: 'MO New-Hire Report + MO W-4',
  KY: 'KY New-Hire Report + K-4', LA: 'LA New-Hire Report + L-4', IL: 'IL New-Hire Report + IL-W-4',
  GA: 'GA New-Hire Report + G-4', IN: 'IN New-Hire Report + WH-4', OK: 'OK New-Hire Report + OK-W-4',
};
function hiringDocsFor(a){
  const st = stateFromCity(a.city || a.state || '') || 'TN';
  return [
    'Federal W-4 — Employee Withholding (2026)', 'Form I-9 — Employment Eligibility Verification',
    'W-9 — Request for Taxpayer ID (1099)', STATE_HIRE_FORMS[st] || (st + ' New-Hire Reporting Form'),
    'Direct Deposit Authorization', 'Offer Letter', 'Safety Agreement', 'Scope of Work',
  ].map(n => ({ name: n, signed: false }));
}
function sendHirePackage(a, emp, token){
  const pkg = { id: uid('hp'), applicantId: a.id, employeeId: emp.id, name: emp.name, position: a.position, email: a.email || '',
    portalToken: token, docs: hiringDocsFor(a), status: 'sent', sentAt: new Date().toISOString(), returnedAt: null };
  ctx.db.hirePackages.push(pkg);
  const portal = ctx.db.portals.find(p => p.token === token);
  if (portal) portal.docs = pkg.docs.map(d => ({ name: d.name, signed: false }));
  if (pkg.email) sendEmail(pkg.email, 'Action required: your Lines & Logos new-hire packet',
    `Hi ${a.firstName || firstName(emp.name)} — welcome aboard! Your new-hire e-sign packet is ready: federal W-4, I-9, W-9, your state new-hire paperwork, direct deposit authorization, safety agreement, and offer letter. Sign everything here: /portal.html?token=${token} — once the packet is back, our Hiring Agent schedules your video interview automatically.`);
  notify(ctx.db.settings.quotes.approvalEmail, `Hiring Agent: e-sign packet sent — ${emp.name}`,
    `Tax forms + state-required paperwork sent to ${pkg.email || 'the new hire'}. Video interview auto-schedules when the signed packet comes back.`, ['in-app']);
  logActivity(`Hiring Agent sent e-sign packet to ${emp.name} (W-4, I-9, W-9, state new-hire forms, offer letter)`);
  return pkg;
}
function nextBusinessDay(skipDays, hhmm){
  let t = Date.now() + skipDays * 864e5;
  let d = new Date(t);
  while ([0,6].includes(d.getDay())) { t += 864e5; d = new Date(t); }
  return d.toISOString().slice(0,10) + 'T' + hhmm + ':00';
}
function scheduleInterview(pkg){
  if (ctx.db.interviews.some(i => i.packageId === pkg.id)) return null;
  const when = nextBusinessDay(2, '10:00');
  const iv = { id: uid('iv'), packageId: pkg.id, applicantId: pkg.applicantId, name: pkg.name, position: pkg.position,
    when, link: 'https://meet.linesandlogos.com/' + pkg.portalToken.slice(0,10), status: 'scheduled', createdAt: new Date().toISOString() };
  ctx.db.interviews.push(iv);
  addEvent(`Video interview — ${pkg.name} (${pkg.position})`, 'interview', when.slice(0,10), { time: '10:00 AM CT', link: iv.link, applicantId: pkg.applicantId });
  notify(ctx.db.settings.quotes.approvalEmail, `Interview scheduled — ${pkg.name}`,
    `Signed hire packet received and stored. Video interview: ${when.slice(0,10)} at 10:00 AM CT — ${iv.link}. Added to the calendar.`, ['in-app','email']);
  if (pkg.email) sendEmail(pkg.email, 'Your Lines & Logos interview is scheduled',
    `Thanks ${firstName(pkg.name)} — your paperwork is complete and stored. Your video interview is set for ${when.slice(0,10)} at 10:00 AM CT: ${iv.link}`);
  logActivity(`Hiring Agent: ${pkg.name} returned the signed packet → video interview scheduled ${when}`);
  return iv;
}

/* ================= PROCUREMENT AGENT ================= */
function sourceBestVendor(material, qty, neededBy){
  const offers = ctx.db.vendorCatalog.filter(o => o.material === material).map(o => {
    const arrives = new Date(Date.now() + o.shipDays * 864e5).toISOString().slice(0,10);
    return { vendor: o.vendor, unitPrice: o.unitPrice, shipDays: o.shipDays, carrier: o.carrier,
      total: Math.round(o.unitPrice * qty), arrives,
      meetsDeadline: neededBy ? new Date(arrives) <= new Date(neededBy + 'T23:59:59') : true };
  }).sort((a, b) => (b.meetsDeadline - a.meetsDeadline) || (a.total - b.total) || (a.shipDays - b.shipDays));
  return { best: offers[0] || null, considered: offers };
}
/* items: [{material, qty}] → one draft PO per winning vendor, each with an approval + admin notification */
function draftProcurement(items, opts){
  opts = opts || {};
  const byVendor = {}; const comparisons = [];
  for (const it of items){
    const name = it.material || it.name;
    const { best, considered } = sourceBestVendor(name, it.qty, opts.neededBy);
    comparisons.push({ material: name, qty: it.qty, best, considered });
    if (!best) continue;
    const v = byVendor[best.vendor] = byVendor[best.vendor] || { vendor: best.vendor, shipDays: best.shipDays, carrier: best.carrier, lines: [], total: 0 };
    v.lines.push({ name, qty: it.qty, unitPrice: best.unitPrice, amount: best.total });
    v.total += best.total; v.shipDays = Math.max(v.shipDays, best.shipDays);
  }
  const pos = [];
  for (const v of Object.values(byVendor)){
    // skip if an open PO already covers the same materials
    const open = ctx.db.purchaseOrders.some(p => ['awaiting-approval','ordered'].includes(p.status) &&
      (p.items || []).some(l => v.lines.some(nl => nl.name === l.name)));
    if (open) continue;
    const vendor = ctx.db.vendors.find(x => x.name === v.vendor);
    const po = { id: uid('po'), number: 'PO-2026-' + String(ctx.db.purchaseOrders.length + 11).padStart(3,'0'),
      vendorId: vendor ? vendor.id : null, vendor: v.vendor, items: v.lines, item: v.lines.map(l => l.name).join(', '),
      total: Math.round(v.total), amount: Math.round(v.total), status: 'awaiting-approval',
      date: new Date().toISOString().slice(0,10), createdAt: new Date().toISOString(), auto: true,
      jobId: opts.jobId || null, neededBy: opts.neededBy || null,
      shipEta: new Date(Date.now() + v.shipDays * 864e5).toISOString().slice(0,10), carrier: v.carrier, agent: 'Procurement Agent' };
    ctx.db.purchaseOrders.push(po);
    const offersCompared = comparisons.reduce((s, c) => s + c.considered.length, 0);
    ctx.db.approvals.push({ id: uid('apv'), type: 'purchase', poId: po.id,
      title: `${po.number} — ${v.vendor} (${v.lines.map(l => l.name).join(', ')})`, amount: po.total,
      requestedBy: 'Procurement Agent', status: 'pending', created: po.date,
      detail: `Best price + earliest qualifying ship date of ${offersCompared} vendor offers compared. ETA ${po.shipEta} via ${v.carrier}${opts.neededBy ? ' — needed by ' + opts.neededBy : ''}. Approve and the agent places the order.` });
    notify(ctx.db.settings.quotes.approvalEmail, `Approval needed: ${po.number} — $${po.total.toLocaleString()}`,
      `Procurement Agent sourced ${v.lines.map(l => l.qty + '× ' + l.name).join(', ')} from ${v.vendor} (best price/ship date, ETA ${po.shipEta}). Approve in Agents & Admin → Approvals and the order is placed automatically.`, ['in-app','email']);
    logActivity(`Procurement Agent drafted ${po.number} → ${v.vendor} ($${po.total.toLocaleString()}, ETA ${po.shipEta}) — awaiting approval`);
    pos.push(po);
  }
  return { pos, comparisons };
}
function placeOrder(po){
  po.status = 'ordered'; po.orderedAt = new Date().toISOString();
  po.tracking = (po.carrier || 'FedEx Freight').split(' ')[0].toUpperCase() + '-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  addEvent(`PO placed — ${po.number} (${po.vendor})`, 'order', po.orderedAt.slice(0,10), { vendor: po.vendor, total: po.total, tracking: po.tracking });
  addEvent(`Shipping — ${po.vendor} (${po.number})`, 'shipping', po.shipEta, { carrier: po.carrier, tracking: po.tracking, status: 'in transit', poId: po.id });
  notify(ctx.db.settings.quotes.approvalEmail, `Order placed: ${po.number} — tracking ${po.tracking}`,
    `${po.vendor} confirmed. ${(po.items || []).map(i => i.qty + '× ' + i.name).join(', ')} — $${po.total.toLocaleString()} via ${po.carrier}, ETA ${po.shipEta}. Tracking: ${po.tracking}. Delivery is on the calendar.`, ['in-app','email']);
  logActivity(`Procurement Agent placed ${po.number} with ${po.vendor} — ${po.carrier} tracking ${po.tracking}, ETA ${po.shipEta}`);
}
function deliverDueShipments(){
  const today = new Date().toISOString().slice(0,10);
  const done = [];
  for (const po of ctx.db.purchaseOrders.filter(p => p.status === 'ordered' && p.shipEta && p.shipEta <= today)){
    po.status = 'delivered'; po.deliveredAt = new Date().toISOString();
    for (const line of (po.items || [])){
      const inv = ctx.db.inventory.find(i => i.name === line.name || i.id === line.itemId);
      if (inv) txItem(inv, +line.qty, `Received — ${po.number} (${po.vendor})`, po.jobId);
    }
    addEvent(`Delivered — ${po.vendor} (${po.number})`, 'delivery', today, { tracking: po.tracking });
    notify(ctx.db.settings.quotes.approvalEmail, `Delivered: ${po.number}`,
      `${(po.items || []).map(i => i.qty + '× ' + i.name).join(', ')} received from ${po.vendor} (${po.tracking}). Inventory updated.`, ['in-app']);
    logActivity(`Procurement: ${po.number} delivered — inventory restocked`);
    done.push(po.number);
  }
  return done;
}
/* infer material needs for a contracted future job (service from title, sqft from value) minus stock on hand */
function materialsForJob(job){
  const t = (job.title || '').toLowerCase();
  const key = /restripe/.test(t) ? 'restripe' : /wrap/.test(t) ? 'wallwrap' : /donor/.test(t) ? 'donorswall'
    : /sign|parking|lot/.test(t) ? 'signage' : /playground|rubber/.test(t) ? 'playground' : 'refinish';
  const svc = SERVICES[key];
  const sqft = Math.max(2000, Math.round(job.value / (svc.materialPerSqft + 1.6)));   // back-solve sq ft from contract value
  const neededBy = job.due ? new Date(new Date(job.due).getTime() - 3 * 864e5).toISOString().slice(0,10) : null;
  const items = [];
  for (const line of (CONSUMPTION[key] || [])){
    const inv = ctx.db.inventory.find(i => i.id === line.item); if (!inv) continue;
    const need = Math.round(((line.perSqft || 0) * sqft + (line.flat || 0)) * 100) / 100;
    const shortfall = Math.round((need - inv.stock) * 100) / 100;
    if (shortfall > 0) items.push({ material: inv.name, qty: shortfall, unit: inv.unit, need, onHand: inv.stock });
  }
  return { service: svc.label, sqft, neededBy, items };
}

/* ================= logistics & travel agent ================= */
const logistics = require('../lib/logistics');
const logisticsChanges = require('../lib/logistics-changes');
const logisticsCtx = () => ({ db: ctx.db, save, uid, logActivity, notify, push: pushToRole });
const routes = {};
ctx.routes = routes;   // populated below (object-literal + direct assignment sections)
routes['GET /api/trip-plans'] = async (req,res) =>
  json(res, 200, ctx.db.tripPlans.map(p => ({ ...p, contract:(ctx.db.contracts.find(c=>c.id===p.contractId)||{}).title||'—' })));
routes['POST /api/trip-plans'] = async (req,res) => {
  const b = await body(req);
  const plan = await logistics.createTripPlan(b, logisticsCtx());
  json(res, 201, plan);
};
routes['POST /api/trip-plans/estimate'] = async (req,res) => {
  const b = await body(req);
  json(res, 200, logistics.preContractBrief(b, { db: ctx.db }));
};
routes['GET /api/trip-plans/:id'] = async (req,res,id) => {
  const p = ctx.db.tripPlans.find(p => p.id === id); if (!p) return json(res,404,{error:'Trip plan not found'});
  json(res, 200, p);
};
routes['POST /api/trip-plans/:id/approve'] = async (req,res,id) => {
  const u = auth(req); const plan = ctx.db.tripPlans.find(p => p.id === id);
  if (!plan) return json(res,404,{error:'Trip plan not found'});
  if (u && u.role !== 'admin') return json(res,403,{error:'Admin approval required'});
  await logistics.approveTripPlan(id, u ? u.email : 'admin', logisticsCtx());
  json(res, 200, plan);
};
routes['POST /api/trip-plans/:id/reject'] = async (req,res,id) => {
  const u = auth(req); const plan = ctx.db.tripPlans.find(p => p.id === id);
  if (!plan) return json(res,404,{error:'Trip plan not found'});
  plan.status = 'rejected'; plan.approvedBy = u ? u.email : 'admin';
  plan.approvals.push({ by: plan.approvedBy, at: new Date().toISOString(), action: 'rejected' });
  logActivity(`Trip plan ${id} rejected by ${plan.approvedBy}`); save();
  json(res, 200, plan);
};
routes['GET /api/travel-events'] = async (req,res) => json(res, 200, ctx.db.travelEvents);
routes['POST /api/logistics/scan'] = async (req,res) => {
  const found = logisticsChanges.monitorEmails(logisticsCtx());
  json(res, 200, { processed: found });
};
collRoutes(routes, 'travelEvents', { prefix: 'te' });

/* ================= security / SEO / exit / integrations / self-heal ================= */
const securityAgent = require('../lib/security');
const seoAgent = require('../lib/seo');
const exitAdvisor = require('../lib/exit-advisor');
const integrationsLib = require('../lib/integrations');

routes['POST /api/security/scan'] = async (req,res) => {
  const { scan, disclosure } = await securityAgent.runScan(ROOT, ctx.db, { notify, logActivity });
  logActivity(`Security Agent scan: ${scan.total} finding(s), ${scan.autoFixed.length} auto-fixed, ${scan.open} open`);
  json(res, 200, { scan, disclosure: disclosure || null });
};
routes['GET /api/security/findings'] = async (req,res) => json(res, 200, ctx.db.securityFindings);
routes['GET /api/security/disclosures'] = async (req,res) => json(res, 200, ctx.db.disclosures);
routes['POST /api/security/disclosures/:id/approve'] = async (req,res,id) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  json(res, 200, securityAgent.approveDisclosure(ctx.db, id, { notify, logActivity })); save();
};
routes['POST /api/security/disclosures/:id/reject'] = async (req,res,id) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  json(res, 200, securityAgent.rejectDisclosure(ctx.db, id)); save();
};
collRoutes(routes, 'securityFindings', { prefix: 'sf' });
collRoutes(routes, 'disclosures', { prefix: 'ds' });

routes['GET /api/seo/audit'] = async (req,res) => {
  const audit = seoAgent.auditSite(ROOT);
  ctx.db.seoAudits.unshift({ id: uid('sa'), at: new Date().toISOString(), siteScore: audit.siteScore,
    pages: audit.pages.map(p => ({ page: p.page, score: p.score, issueCount: p.issues.length })) });
  ctx.db.seoAudits = ctx.db.seoAudits.slice(0, 50); save();
  json(res, 200, audit);
};
routes['POST /api/seo/apply'] = async (req,res) => {
  const u = auth(req); if (!u || u.role !== 'admin') return json(res,403,{error:'Admin only'});
  const b = await body(req);
  const out = seoAgent.applyFix(ROOT, b.page, b);
  logActivity(`SEO Agent applied approved fix '${b.rule}' on ${b.page} → ${out.ok ? 'ok' : out.reason}`);
  json(res, 200, out);
};
routes['GET /api/seo/audits'] = async (req,res) => json(res, 200, ctx.db.seoAudits);
collRoutes(routes, 'seoAudits', { prefix: 'seoa' });

/* exit & acquisition advisor */
routes['GET /api/exit/stages'] = async (req,res) => json(res, 200, exitAdvisor.STAGES);
routes['GET /api/exit/tracker'] = async (req,res) => {
  json(res, 200, exitAdvisor.computeProgress(exitAdvisor.createTracker(ctx.db.exitTracker && ctx.db.exitTracker[0])));
};
routes['POST /api/exit/tracker'] = async (req,res) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  const b = await body(req);
  const t = exitAdvisor.createTracker(ctx.db.exitTracker && ctx.db.exitTracker[0]);
  if (b.stepId) t.done[b.stepId] = !!b.done;
  if (b.notes) t.notes[b.stepId || '_'] = b.notes;
  ctx.db.exitTracker[0] = t; save();
  json(res, 200, exitAdvisor.computeProgress(t));
};
routes['GET /api/exit/advice'] = async (req,res) => {
  const t = exitAdvisor.createTracker(ctx.db.exitTracker && ctx.db.exitTracker[0]);
  json(res, 200, { advice: exitAdvisor.advise(t, { recurringRevenuePct: ctx.db.settings.pricing ? null : null }) });
};
collRoutes(routes, 'exitTracker', { prefix: 'ext' });

/* integrations & plugins */
routes['GET /api/integrations'] = async (req,res) => json(res, 200, integrationsLib.listConfigured(ctx.db));
routes['POST /api/integrations/:key/config'] = async (req,res,id) => {
  const u = auth(req); if (!u || u.role !== 'admin') return json(res,403,{error:'Admin only'});
  const b = await body(req);
  try { json(res, 200, integrationsLib.setConfig(ctx.db, id, b)); save(); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['POST /api/integrations/:key/test'] = async (req,res,id) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  try { json(res, 200, await integrationsLib.test(ctx.db, id)); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['POST /api/integrations/:key/dispatch'] = async (req,res,id) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  const b = await body(req);
  json(res, 200, await integrationsLib.dispatch(ctx.db, id, b.action, b.payload || {}, { logActivity }));
};
collRoutes(routes, 'integrations', { prefix: 'int' });

/* self-heal */
const selfHeal = require('../lib/selfheal');
routes['POST /api/selfheal/run'] = async (req,res) => {
  const u = auth(req); if (!u || u.role !== 'admin') return json(res,403,{error:'Admin only'});
  json(res, 200, { actions: selfHeal.healNow({ db: ctx.db, dataFile: DB_FILE, save, logActivity, notify, reload: load, quiet: false }) });
};
routes['GET /api/selfheal/log'] = async (req,res) => json(res, 200, (ctx.db.healLog || []).slice(0, 100));

/* continuous improvement agent */
const improveAgent = require('../lib/improve');
routes['POST /api/improve/run'] = async (req,res) => {
  const u = auth(req); if (!u || u.role !== 'admin') return json(res,403,{error:'Admin only'});
  json(res, 200, await improveAgent.runImprovement(ROOT, ctx.db, { logActivity, notify, save }));
};
routes['GET /api/improve/trend'] = async (req,res) => json(res, 200, ctx.db.improvements || []);
routes['GET /api/improve/recommendations'] = async (req,res) => json(res, 200, ctx.db.recommendations || []);
routes['POST /api/improve/recommendations/:id/resolve'] = async (req,res,id) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  const r = (ctx.db.recommendations || []).find(x => x.id === id);
  if (!r) return json(res,404,{error:'Not found'});
  r.status = 'resolved'; r.resolvedBy = u.email; r.resolvedAt = new Date().toISOString();
  save(); json(res, 200, r);
};
collRoutes(routes, 'recommendations', { prefix: 'rec' });

/* ================= go live + self-test ================= */
const goLive = require('../lib/golive');
const selfTest = require('../lib/selftest');
const goliveCtx = () => ({ save, logActivity, notify });
routes['GET /api/golive'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  goLive.ensureTasks(ctx.db, uid);
  json(res, 200, { status: goLive.state(ctx.db), progress: goLive.progress(ctx.db), phases: goLive.PHASES, tasks: ctx.db.launchTasks || [], launchDate: goLive.state(ctx.db).launchDate || null });
};
routes['POST /api/golive/task'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  const t = (ctx.db.launchTasks || []).find(x => x.id === b.id);
  if (!t) return json(res,404,{error:'Task not found'});
  if (b.done !== undefined) t.done = !!b.done;
  if (b.due !== undefined) t.due = b.due || null;
  save(); json(res, 200, t);
};
routes['POST /api/golive/launch-date'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  goLive.state(ctx.db).launchDate = b.launchDate || null;
  const sync = b.launchDate ? goLive.syncMilestones(ctx.db, uid) : { events: 0, reminders: 0 };
  logActivity(`Go Live: launch date set to ${b.launchDate} (${sync.events} milestone(s), ${sync.reminders} reminder(s) scheduled)`);
  json(res, 200, { launchDate: b.launchDate, sync });
};
routes['POST /api/golive/erase-demo'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  if (b.confirm !== 'ERASE') return json(res,400,{error:'Type ERASE to confirm'});
  try { json(res, 200, goLive.eraseDemo(ctx.db, goliveCtx())); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['POST /api/golive/go'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  try { json(res, 200, goLive.goLive(ctx.db, goliveCtx())); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['POST /api/selftest/run'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req).catch(() => ({}));
  const iterations = Math.min(1000, Math.max(1, parseInt(b.iterations) || 1000));
  logActivity(`Self-test: starting ${iterations}-pass loop`);
  const summary = await selfTest.runLoop(routes, { db: ctx.db }, { maxPasses: iterations, token: u.token });
  logActivity(`Self-test complete after ${summary.passes} pass(es): ${summary.verdict} (${summary.bugsFound} bugs)`);
  json(res, 200, summary);
};
routes['GET /api/selftest/invariants'] = async (req,res) => json(res, 200, selfTest.invariants(ctx.db));

/* ================= contractor scheduling & acceptance gate ================= */
const scheduling = require('../lib/scheduling');
const schedCtx = (admin) => ({ logActivity, notify, push: pushToRole, admin: admin || 'admin' });
routes['GET /api/schedule/offers'] = async (req,res) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  if (u.role === 'owner' || u.role === 'admin' || u.role === 'manager' || u.role === 'staff')
    return json(res, 200, ctx.db.jobOffers);
  json(res, 200, ctx.db.jobOffers.filter(o => o.contractorEmail === u.email));
};
routes['POST /api/schedule/offer'] = async (req,res) => {
  const u = gate(req, res, STAFF); if (!u) return;
  const b = await body(req);
  try { json(res, 201, scheduling.offerJob(ctx.db, uid, b.jobId, b.contractorEmail, b.proposedTime, schedCtx(u.email))); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['POST /api/schedule/offers/:id/respond'] = async (req,res,id) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  const b = await body(req);
  try { json(res, 200, scheduling.respond(ctx.db, id, u.email, b.action, b, schedCtx(u.email))); save(); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['POST /api/schedule/offers/:id/accept-counter'] = async (req,res,id) => {
  const u = gate(req, res, STAFF); if (!u) return;
  try { json(res, 200, scheduling.acceptCounter(ctx.db, id, u.email, schedCtx(u.email))); save(); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['POST /api/schedule/jobs/:id/approve'] = async (req,res,id) => {
  const u = gate(req, res, STAFF); if (!u) return;
  const b = await body(req);
  const job = ctx.db.jobs.find(j => j.id === id);
  if (!job) return json(res,404,{error:'Job not found'});
  try {
    scheduling.assertCrewConfirmed(ctx.db, id);               // ← the gate
    job.status = 'approved';
    const contract = scheduling.sendContract(ctx.db, uid, id, b.customerEmail || job.customerEmail, schedCtx(u.email));
    save();
    json(res, 200, { job, contract });
  } catch (e) { json(res, 409, { error: e.message, crewStatus: job.crewStatus }); }
};
routes['GET /api/schedule/calendar'] = async (req,res) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  json(res, 200, scheduling.contractorCalendar(ctx.db, u.email));
};
routes['POST /api/schedule/availability'] = async (req,res) => {
  const u = auth(req); if (!u) return json(res,401,{error:'Login required'});
  const b = await body(req);
  try { json(res, 200, scheduling.setUnavailable(ctx.db, u.email, b.dates || [])); save(); }
  catch (e) { json(res, 400, { error: e.message }); }
};
collRoutes(routes, 'jobOffers', { prefix: 'of' });

/* ================= reputation & disputes ================= */
const reputation = require('../lib/reputation');
const repCfg = () => (ctx.db.settings.reputation = ctx.db.settings.reputation || {});
routes['GET /api/reputation/stats'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, reputation.stats(ctx.db)); };
routes['GET /api/reputation/disputes'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, ctx.db.disputes); };
routes['POST /api/reputation/disputes'] = async (req,res) => {
  const u = gate(req, res, STAFF); if (!u) return;
  const b = await body(req);
  const d = reputation.fileDispute(ctx.db, uid, b);
  notify(ctx.db.settings.quotes.approvalEmail, `New dispute — ${d.category ? d.label : 'financial'}`, `From ${d.customer}: "${(d.reason || '').slice(0,120)}"`, ['in-app', 'email']);
  save(); json(res, 201, d);
};
routes['POST /api/reputation/disputes/:id/resolve'] = async (req,res,id) => {
  const u = gate(req, res, STAFF); if (!u) return;
  const b = await body(req);
  try { json(res, 200, reputation.resolveDispute(ctx.db, id, b.action, u.email)); save(); }
  catch (e) { json(res, 404, { error: e.message }); }
};
routes['GET /api/reputation/reviews'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, ctx.db.reviews); };
routes['POST /api/reputation/reviews'] = async (req,res) => {
  const u = gate(req, res, STAFF); if (!u) return;
  const b = await body(req);
  const r = reputation.ingestReview(ctx.db, uid, b, repCfg().autoRespond);
  save(); json(res, 201, r);
};
routes['POST /api/reputation/reviews/:id/approve-response'] = async (req,res,id) => {
  const u = gate(req, res, STAFF); if (!u) return;
  const r = ctx.db.reviews.find(x => x.id === id);
  if (!r) return json(res,404,{error:'Not found'});
  r.status = 'responded'; r.respondedBy = u.email; r.respondedAt = new Date().toISOString(); r.responseSent = r.responseDraft;
  save(); json(res, 200, r);
};
routes['POST /api/reputation/scan'] = async (req,res) => {
  const u = gate(req, res, STAFF); if (!u) return;
  json(res, 200, { processed: reputation.monitorEmails(ctx.db, { uid, notify, push: pushToRole }) });
};
collRoutes(routes, 'reviews', { prefix: 'rev' });
collRoutes(routes, 'disputes', { prefix: 'dsp' });

/* ================= license & insurance center ================= */
const licensing = require('../lib/licensing');
routes['GET /api/licensing/requirements'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  json(res, 200, licensing.REQUIREMENTS.map(r => ({ ...r, cheapest: licensing.cheapestFor(r.key) })));
};
routes['GET /api/licensing/summary'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, licensing.summary(ctx.db)); };
routes['GET /api/licensing'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, ctx.db.licenses); };
routes['POST /api/licensing'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  json(res, 201, licensing.addItem(ctx.db, uid, b)); save();
};
routes['DELETE /api/licensing/:id'] = async (req,res,id) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  try { licensing.removeItem(ctx.db, id); save(); json(res, 200, { ok: true }); }
  catch (e) { json(res, 404, { error: e.message }); }
};
routes['PATCH /api/licensing/:id'] = async (req,res,id) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const it = (ctx.db.licenses || []).find(x => x.id === id);
  if (!it) return json(res, 404, { error: 'Not found' });
  const b = await body(req); delete b.id;
  for (const k of ['name','type','provider','policyNumber','cost','expiresAt','renewsEveryMonths','notes'])
    if (b[k] !== undefined) it[k] = b[k];
  save(); json(res, 200, it);
};
collRoutes(routes, 'licenses', { prefix: 'lic' });

/* ================= business valuation agent ================= */
const valuation = require('../lib/valuation');
routes['GET /api/valuation'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const d = valuation.gatherData(ctx.db);
  const v = valuation.computeValuation(d, ctx.db);
  json(res, 200, { ...d, ...v, plan: valuation.improvementPlan(d, v) });
};
routes['GET /api/valuation/report'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const r = valuation.generateReport(ctx.db);
  ctx.db.valuations.unshift({ id: uid('val'), at: new Date().toISOString(), total: r.valuation.total, score: r.valuation.score });
  ctx.db.valuations = ctx.db.valuations.slice(0, 24); save();
  json(res, 200, r);
};
routes['POST /api/valuation/assumptions'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  ctx.db.settings.valuation = Object.assign({}, ctx.db.settings.valuation, { ownerComp: +b.ownerComp || undefined, addBacks: +b.addBacks || undefined });
  save(); json(res, 200, ctx.db.settings.valuation);
};
routes['GET /api/valuation/handoff'] = async (req,res) => { const u = gate(req, res, ['owner','admin']); if (!u) return; json(res, 200, valuation.handoffStep(ctx.db)); };
routes['POST /api/valuation/handoff'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  if (b.active !== undefined) { ctx.db.settings.handoff = ctx.db.settings.handoff || {}; ctx.db.settings.handoff.active = !!b.active; if (!b.active) ctx.db.settings.handoff.sameName = null; }
  if (b.sameName) valuation.answerHandoff(ctx.db, b.sameName);
  save(); json(res, 200, valuation.handoffStep(ctx.db));
};

/* ================= business documents & funding agent ================= */
const funding = require('../lib/funding');
routes['GET /api/funding/profile'] = async (req,res) => { const u = gate(req, res, ['owner','admin']); if (!u) return; json(res, 200, funding.profile(ctx.db)); };
routes['POST /api/funding/profile'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  ctx.db.settings.fundingProfile = Object.assign({}, ctx.db.settings.fundingProfile, b); save();
  const s = funding.sweep(ctx.db, { notify, push: pushToRole, save });   // re-match immediately
  json(res, 200, { profile: ctx.db.settings.fundingProfile, ...s });
};
routes['POST /api/funding/documents/:type/generate'] = async (req,res,id) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  try { json(res, 201, funding.generateDoc(ctx.db, id)); save(); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['GET /api/funding/documents'] = async (req,res) => { const u = gate(req, res, ['owner','admin']); if (!u) return; json(res, 200, ctx.db.fundingDocs); };
routes['GET /api/funding/playbook'] = async (req,res) => { const u = gate(req, res, ['owner','admin']); if (!u) return; json(res, 200, funding.PLAYBOOK); };
routes['GET /api/funding/grants'] = async (req,res) => { const u = gate(req, res, ['owner','admin']); if (!u) return; json(res, 200, funding.matchGrants(ctx.db)); };
routes['POST /api/funding/grants/:id/draft'] = async (req,res,id) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  try { json(res, 201, funding.writeGrantDraft(ctx.db, id)); save(); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['GET /api/funding/submissions'] = async (req,res) => { const u = gate(req, res, ['owner','admin']); if (!u) return; json(res, 200, ctx.db.grantSubmissions); };
routes['POST /api/funding/submissions/:id/approve'] = async (req,res,id) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const s = ctx.db.grantSubmissions.find(x => x.id === id);
  if (!s) return json(res,404,{error:'Not found'});
  s.status = 'approved'; s.approvedBy = u.email; s.approvedAt = new Date().toISOString();
  logActivity(`Grant draft approved: ${s.grantName} by ${u.email} — ready to file at ${s.url}`);
  save(); json(res, 200, s);
};
routes['POST /api/funding/submissions/:id/submit'] = async (req,res,id) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const s = ctx.db.grantSubmissions.find(x => x.id === id);
  if (!s) return json(res,404,{error:'Not found'});
  if (s.status !== 'approved') return json(res, 409, { error: 'Approve the draft before marking it submitted' });
  s.status = 'submitted'; s.submittedAt = new Date().toISOString(); s.submittedBy = u.email;
  save(); json(res, 200, s);
};

/* ================= analytics + newsletter ================= */
const analytics = require('../lib/analytics');
const newsletter = require('../lib/newsletter');
routes['GET /api/analytics/summary'] = async (req,res) => {
  const u = gate(req, res, STAFF); if (!u) return;
  json(res, 200, analytics.summary(ctx.db));
};
/* public newsletter endpoints */
routes['POST /api/newsletter/subscribe'] = async (req,res) => {
  const b = await body(req);
  try {
    const r = newsletter.subscribe(ctx.db, b); save();
    json(res, 200, { ok: true, reactivated: r.reactivated, email: r.sub.email });
  } catch (e) { json(res, 400, { error: e.message }); }
};
routes['GET /api/newsletter/unsubscribe'] = async (req,res) => {
  const t = (req.url.split('?t=')[1] || '').split('&')[0];
  try { newsletter.unsubscribe(ctx.db, decodeURIComponent(t)); save(); json(res, 200, { ok: true, message: 'Unsubscribed — sorry to see you go.' }); }
  catch (e) { json(res, 404, { error: e.message }); }
};
routes['GET /api/newsletter/open'] = async (req,res) => {
  const q = req.url.split('?')[1] || '';
  const c = (q.match(/c=([^&]+)/) || [])[1];
  const s = (q.match(/s=([^&]+)/) || [])[1];
  newsletter.trackOpen(ctx.db, c, s); save();
  const pixel = Buffer.from('47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b', 'hex');
  res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' });
  res.end(pixel);
};
/* admin newsletter management */
routes['GET /api/newsletter/stats'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, newsletter.stats(ctx.db)); };
routes['GET /api/newsletter/subscribers'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, ctx.db.subscribers); };
routes['POST /api/newsletter/subscribers/remove'] = async (req,res) => {
  const u = gate(req, res, STAFF); if (!u) return;
  const b = await body(req);
  try { newsletter.unsubscribe(ctx.db, b.email); save(); json(res, 200, { ok: true }); }
  catch (e) { json(res, 404, { error: e.message }); }
};
routes['POST /api/newsletter/draft'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  json(res, 201, newsletter.draftCampaign(ctx.db, { ...b, createdBy: u.email })); save();
};
routes['GET /api/newsletter/campaigns'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return; json(res, 200, ctx.db.campaigns); };
routes['POST /api/newsletter/campaigns/:id/send'] = async (req,res,id) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  try { json(res, 200, newsletter.sendCampaign(ctx.db, id, { logActivity })); save(); }
  catch (e) { json(res, 400, { error: e.message }); }
};
routes['GET /api/newsletter/news-items'] = async (req,res) => { const u = gate(req, res, STAFF); if (!u) return;
  ctx.db.newsItems = ctx.db.newsItems || []; json(res, 200, ctx.db.newsItems); };
routes['POST /api/newsletter/news-items'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  ctx.db.newsItems = ctx.db.newsItems || [];
  ctx.db.newsItems.unshift({ id: 'ni' + Date.now(), title: b.title, body: b.body || '', url: b.url || null, addedAt: new Date().toISOString(), curated: true });
  save(); json(res, 201, ctx.db.newsItems[0]);
};
collRoutes(routes, 'subscribers', { prefix: 'sub' });
collRoutes(routes, 'campaigns', { prefix: 'cmp' });


};
