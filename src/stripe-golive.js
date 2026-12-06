/* stripe-golive — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function (ctx) {
const { ROOT, body, gate, hash, json, logActivity, notify, readRaw, routes, save, uid } = ctx;
/* ================= STRIPE (Payments, Invoicing, Tax) — zero-dep client ================= */
function stripeKeys(){
  const s = (ctx.db.settings.integrations && ctx.db.settings.integrations.stripe) || {};
  return { publishable: s.publishable || process.env['STRIPE_PUBLISHABLE_KEY'] || '',
           secret: s.secret || process.env['STRIPE_SECRET_KEY'] || '',
           webhook: s.webhookSecret || process.env['STRIPE_WEBHOOK_SECRET'] || '' };
}
const stripeConfigured = () => !!stripeKeys().secret;
const maskStripeKey = (k) => !k ? '' : (k.length <= 12 ? '••••' + k.slice(-4) : k.slice(0, 8) + '…' + k.slice(-4));

const { request } = require('../lib/net');
const stripeBase = () => (process.env.STRIPE_API_BASE || 'https://api.stripe.com/v1').replace(/\/$/, '');
async function stripeApi(method, path, params, idempotencyKey){
  const { secret } = stripeKeys();
  if (!secret) { const e = new Error('Stripe not configured'); e.code = 'NOT_CONFIGURED'; throw e; }
  const qs = params ? new URLSearchParams(Object.entries(params).filter(([,v]) => v !== undefined && v !== null && v !== '')).toString() : '';
  const headers = { 'Authorization': 'Bearer ' + secret };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const isGet = method === 'GET';
  if (!isGet) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  try {
    const r = await request(stripeBase() + path + (isGet && qs ? '?' + qs : ''),
      { method, headers, body: isGet ? undefined : (qs || undefined), idempotent: isGet || !!idempotencyKey });
    return r.json || {};
  } catch (e) {
    throw new Error('Stripe ' + path + ': ' + ((e.body && e.body.error && e.body.error.message) || e.message));
  }
}
ctx.stripeApi = stripeApi; ctx.stripeConfigured = () => !!stripeKeys().secret;

routes['GET /api/stripe/status'] = async (req,res) => {
  const k = stripeKeys();
  json(res,200,{ configured: stripeConfigured(),
    mode: k.secret.startsWith('sk_live') ? 'live' : k.secret ? 'test' : 'none',
    publishableMasked: maskStripeKey(k.publishable), secretMasked: maskStripeKey(k.secret), webhookSet: !!k.webhook });
};

routes['POST /api/stripe/config'] = async (req,res) => {   // staff-gated by the central role gate
  const b = await body(req);
  ctx.db.settings.integrations = ctx.db.settings.integrations || {};
  ctx.db.settings.integrations.stripe = {
    publishable: String(b.publishable || ''), secret: String(b.secret || ''), webhookSecret: String(b.webhookSecret || '') };
  save();
  logActivity('Stripe configuration updated (' + (String(b.secret || '').startsWith('sk_live') ? 'LIVE' : 'test') + ' mode)');
  json(res,200,{ ok:true, mode: String(b.secret || '').startsWith('sk_live') ? 'live' : 'test', secretMasked: maskStripeKey(b.secret) });
};

routes['POST /api/stripe/checkout'] = async (req,res) => {
  if (!stripeConfigured())
    return json(res,503,{ configured:false, error:'Stripe is not configured — set STRIPE_SECRET_KEY (see README)' });
  const b = await body(req);
  const inv = ctx.db.invoices.find(x => x.id === b.invoiceId);
  if (!inv) return json(res,404,{ error:'Invoice not found' });
  if (inv.status === 'paid') return json(res,409,{ error:'Invoice already paid' });
  const items = (inv.items && inv.items.length ? inv.items : [{ description: inv.description || ('Invoice ' + inv.id), amount: inv.total }]);
  const params = {};
  items.forEach((it, i) => {
    params['line_items[' + i + '][price_data][currency]'] = 'usd';
    params['line_items[' + i + '][price_data][unit_amount]'] = String(Math.round(Number(it.amount) * 100));
    params['line_items[' + i + '][price_data][product_data][name]'] = String(it.description || ('Invoice ' + inv.id));
    params['line_items[' + i + '][quantity]'] = '1';
  });
  const origin = String(b.origin || 'https://linesandlogosteam.com');
  params['mode'] = 'payment';
  params['success_url'] = String(b.successUrl || (origin + '/customer.html?paid=1&session_id={CHECKOUT_SESSION_ID}'));
  params['cancel_url'] = String(b.cancelUrl || (origin + '/customer.html?canceled=1'));
  params['metadata[invoiceId]'] = inv.id;
  params['metadata[customer]'] = inv.customer || '';
  const wantTax = b.tax !== false;
  if (wantTax) params['automatic_tax[enabled]'] = 'true';           // Stripe Tax — sales tax by billing address
  params['billing_address_collection'] = 'required'; // address required for tax calculation
  try {
    const session = await stripeApi('POST', '/checkout/sessions', params, 'll-co-' + inv.id + '-' + crypto.createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 24));
    logActivity('Stripe checkout session created for ' + inv.id + (inv.customer ? ' (' + inv.customer + ')' : ''));
    save();
    json(res,200,{ url: session.url, sessionId: session.id, configured:true });
  } catch (e) {
    json(res,502,{ error: String(e.message || e), hint: 'If this mentions automatic tax, activate Stripe Tax on the account (Dashboard → Tax) or send tax:false to skip it.' });
  }
};

/* Hosted Invoicing — create a real Stripe invoice (hosted page: cards, ACH bank transfer,
   reminders, Stripe Tax) from an OS invoice. Draft → items → finalize; Stripe emails the link. */
routes['POST /api/stripe/invoice'] = async (req,res) => {
  if (!stripeConfigured())
    return json(res,503,{ configured:false, error:'Stripe is not configured — set STRIPE_SECRET_KEY (see README)' });
  const b = await body(req);
  const inv = ctx.db.invoices.find(x => x.id === b.invoiceId);
  if (!inv) return json(res,404,{ error:'Invoice not found' });
  if (inv.status === 'paid') return json(res,409,{ error:'Invoice already paid' });
  if (inv.stripeInvoiceId){   // already sent — refresh and return the existing hosted page
    try {
      const cur = await stripeApi('GET', '/invoices/' + encodeURIComponent(inv.stripeInvoiceId));
      return json(res,200,{ url: cur.hosted_invoice_url, stripeInvoiceId: cur.id, status: cur.status, configured:true, alreadySent:true });
    } catch (e) { /* fall through and re-send */ }
  }
  const wantTax = b.tax !== false;
  const name = String(b.customer || inv.account || inv.customer || 'Lines & Logos Customer').slice(0,120);
  const acct = ctx.db.accounts.find(a => a.name && (a.name === inv.account || a.name === inv.customer));
  const contact = acct && ctx.db.contacts ? ctx.db.contacts.find(c => c.accountId === acct.id && c.email) : null;
  const email = String(b.email || (acct && acct.email) || (contact && contact.email) || '').slice(0,120);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return json(res,400,{ error:'A customer email is required for a Stripe-hosted invoice (Stripe emails them the payment link).', needEmail:true, customer:name });
  const termsDays = Number(ctx.db.settings.invoiceTermsDays) > 0 ? Number(ctx.db.settings.invoiceTermsDays) : 30;
  /* Stripe caches idempotent responses (including failures) for 24h under the same key,
     so each NEW attempt gets its own key; a true network retry of the same attempt reuses it. */
  const idem = 'os-invoice-' + inv.id + '-' + hash(email).slice(0,10) + '-a' + (inv.stripeAttempts || 0);
  const items = (inv.items && inv.items.length ? inv.items : [{ description: inv.description || ('Invoice ' + (inv.number || inv.id)), amount: inv.total != null ? inv.total : inv.amount }]);
  try {
    // 1) customer — reuse an existing one tagged with our name, else create
    let customer = null;
    try {
      const found = await stripeApi('GET', '/customers/search?query=' + encodeURIComponent('metadata["os_customer"]:"' + name + '"') + '&limit=1');
      customer = found.data && found.data[0];
    } catch (e) {}
    if (!customer){
      customer = await stripeApi('POST', '/customers', { name, email, 'metadata[os_customer]': name }, idem + '-customer');
    } else if (!customer.email){
      customer = await stripeApi('POST', '/customers/' + encodeURIComponent(customer.id), { email }, idem + '-customer-email');
    }
    // 2) draft invoice
    const draft = await stripeApi('POST', '/invoices', {
      customer: customer.id,
      collection_method: 'send_invoice',
      days_until_due: String(termsDays),
      auto_advance: 'false',
      'metadata[os_invoice_id]': inv.id,
      'metadata[os_customer]': name
    }, idem + '-draft');
    // 3) line items
    for (let i = 0; i < items.length; i++){
      const it = items[i];
      const amt = Number(it.amount != null ? it.amount : it.total) || 0;
      if (amt <= 0) continue;
      await stripeApi('POST', '/invoiceitems', {
        customer: customer.id, invoice: draft.id,
        description: String(it.description || ('Line ' + (i + 1))).slice(0,300),
        amount: String(Math.round(amt * 100)), currency: 'usd',
        'metadata[os_invoice_id]': inv.id
      }, idem + '-item-' + i);
    }
    // 4) finalize (auto-sends via send_invoice) — try with Stripe Tax first, retry without if the account/customer can't support it
    let sent;
    try {
      sent = await stripeApi('POST', '/invoices/' + encodeURIComponent(draft.id) + '/finalize', wantTax ? { 'automatic_tax[enabled]': 'true' } : {}, idem + '-finalize');
    } catch (e) {
      if (!wantTax || !/tax|address/i.test(String(e.message))) throw e;
      sent = await stripeApi('POST', '/invoices/' + encodeURIComponent(draft.id) + '/finalize', {}, idem + '-finalize');
      inv.taxNote = 'Stripe Tax skipped (no customer address / Tax not activated) — charged untaxed; built-in table remains the quote-time estimate.';
    }
    inv.stripeInvoiceId = sent.id; inv.stripeCustomerId = customer.id;
    inv.hostedInvoiceUrl = sent.hosted_invoice_url; inv.invoicePdf = sent.invoice_pdf || null;
    inv.stripeStatus = sent.status; inv.sentVia = 'stripe'; inv.sentAt = new Date().toISOString();
    if (inv.status !== 'paid') inv.status = 'sent';
    logActivity('Stripe invoice ' + sent.number + ' sent for ' + inv.id + ' (' + name + ') — due in ' + termsDays + 'd');
    save();
    json(res,200,{ url: sent.hosted_invoice_url, pdf: sent.invoice_pdf || null, stripeInvoiceId: sent.id, number: sent.number, status: sent.status, configured:true });
  } catch (e) {
    inv.stripeAttempts = (inv.stripeAttempts || 0) + 1;   // next attempt gets a fresh idempotency key
    save();
    json(res,502,{ error: String(e.message || e), hint: 'Check the Stripe key mode (test vs live) and that Invoicing is enabled on the account.' });
  }
};

/* On-demand reconciliation — pull a Stripe invoice's current status back onto the OS record. */
routes['GET /api/stripe/invoice-status'] = async (req,res) => {
  if (!stripeConfigured()) return json(res,503,{ error:'Stripe keys not configured' });
  const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
  const inv = ctx.db.invoices.find(x => x.id === id);
  if (!inv) return json(res,404,{ error:'Invoice not found' });
  if (!inv.stripeInvoiceId) return json(res,404,{ error:'Not sent to Stripe yet' });
  try {
    const s = await stripeApi('GET', '/invoices/' + encodeURIComponent(inv.stripeInvoiceId));
    const map = { draft:'draft', open:'sent', paid:'paid', uncollectible:'uncollectible', void:'void' };
    if (s.status === 'paid' && inv.status !== 'paid'){
      inv.status = 'paid'; inv.paidAt = new Date().toISOString();
      ctx.db.payments.push({ id: uid('pay'), invoiceId: inv.id, customer: inv.customer || inv.account || '',
        amount: Number(s.amount_paid) / 100, method: 'stripe-invoice', stripeInvoiceId: s.id,
        tax: Number((s.total_details && s.total_details.amount_tax) || 0) / 100, at: new Date().toISOString() });
      notify('admin', 'Invoice paid via Stripe', inv.id + ' — $' + (Number(s.amount_paid) / 100).toFixed(2));
      logActivity('Stripe invoice paid: ' + inv.id);
    } else if (map[s.status] && inv.status !== 'paid'){ inv.status = map[s.status] === 'sent' ? 'sent' : map[s.status]; inv.stripeStatus = s.status; }
    else inv.stripeStatus = s.status;
    save();
    json(res,200,{ stripeStatus: s.status, status: inv.status, amountPaid: Number(s.amount_paid) / 100, hostedInvoiceUrl: s.hosted_invoice_url, number: s.number });
  } catch (e) { json(res,502,{ error: String(e.message || e) }); }
};

function verifyStripeSig(rawBody, sigHeader, secret){
  if (!sigHeader || !secret) return false;
  const parts = {};
  for (const kv of String(sigHeader).split(',')) { const [k, v] = kv.split('='); parts[k.trim()] = v; }
  if (!parts['t'] || !parts['v1']) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts['t'])) > 300) return false;  // 5-minute tolerance
  const mac = crypto.createHmac('sha256', secret).update(parts['t'] + '.' + rawBody).digest('hex');
  const a = Buffer.from(mac), b = Buffer.from(parts['v1']);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

routes['POST /api/stripe/webhook'] = async (req,res) => {
  const k = stripeKeys();
  if (!k.webhook) return json(res,503,{ error:'Webhook secret not configured' });
  const raw = (await readRaw(req, 1024 * 1024)).toString('utf8');
  if (!verifyStripeSig(raw, req.headers['stripe-signature'], k.webhook))
    return json(res,400,{ error:'Invalid webhook signature' });
  let event;
  try { event = JSON.parse(raw); } catch { return json(res,400,{ error:'Invalid JSON' }); }
  // idempotency: Stripe retries deliveries, so each event id is processed once
  const seen = (ctx.db.stripeEvents ||= []);
  if (event.id && seen.includes(event.id)) return json(res,200,{ received:true, duplicate:true });
  if (event.id){ seen.push(event.id); if (seen.length > 1000) seen.splice(0, seen.length - 1000); }
  const findInv = meta => (meta && (meta.os_invoice_id || meta.invoiceId)) ? ctx.db.invoices.find(x => x.id === (meta.os_invoice_id || meta.invoiceId)) : null;
  const markPaid = (inv, amountDollars, taxDollars, method, ref) => {
    if (!inv || inv.status === 'paid') return;
    inv.status = 'paid'; inv.paidAt = new Date().toISOString(); inv.stripeStatus = 'paid';
    ctx.db.payments.push({ id: uid('pay'), invoiceId: inv.id, customer: inv.customer || inv.account || '',
      amount: amountDollars, method, tax: taxDollars, at: new Date().toISOString(), ...ref });
    notify('admin', 'Invoice paid via Stripe', inv.id + ' — $' + amountDollars.toFixed(2) + (taxDollars ? ' (incl. $' + taxDollars.toFixed(2) + ' tax)' : ''));
    logActivity('Stripe payment received: ' + inv.id + ' via ' + method);
    save();
  };
  switch (event.type){
    case 'checkout.session.completed': {
      const s = event.data.object;
      const inv = findInv(s.metadata || {});
      if (inv){
        const taxDollars = Number((s.total_details && s.total_details.amount_tax) || 0) / 100;
        markPaid(inv, Number(s.amount_total) / 100, taxDollars, 'stripe', { stripeSession: s.id });
      }
      break;
    }
    case 'invoice.paid': {
      const s = event.data.object;
      const inv = findInv(s.metadata || {}) || ctx.db.invoices.find(x => x.stripeInvoiceId === s.id);
      if (inv) markPaid(inv, Number(s.amount_paid) / 100, Number((s.total_details && s.total_details.amount_tax) || 0) / 100, 'stripe-invoice', { stripeInvoiceId: s.id });
      break;
    }
    case 'invoice.payment_failed': {
      const s = event.data.object;
      const inv = findInv(s.metadata || {}) || ctx.db.invoices.find(x => x.stripeInvoiceId === s.id);
      if (inv && inv.status !== 'paid'){
        inv.stripeStatus = 'payment_failed';
        notify('admin', 'Stripe invoice payment failed', (inv.number || inv.id) + ' — attempt failed. Hosted page: ' + (s.hosted_invoice_url || inv.hostedInvoiceUrl || ''));
        logActivity('Stripe invoice payment failed: ' + inv.id);
        save();
      }
      break;
    }
    case 'invoice.voided':
    case 'invoice.marked_uncollectible': {
      const s = event.data.object;
      const inv = findInv(s.metadata || {}) || ctx.db.invoices.find(x => x.stripeInvoiceId === s.id);
      if (inv && inv.status !== 'paid'){
        inv.status = event.type === 'invoice.voided' ? 'void' : 'uncollectible'; inv.stripeStatus = s.status;
        logActivity('Stripe invoice ' + event.type.replace('invoice.', '') + ': ' + inv.id);
        save();
      }
      break;
    }
    case 'credit_note.created': {
      const cn = event.data.object;
      const inv = ctx.db.invoices.find(x => x.stripeInvoiceId === cn.invoice);
      ctx.db.financialAlerts.push({ id: uid('fa'), kind: 'credit_note', severity: 'medium',
        title: 'Stripe credit note issued' + (inv ? ' on ' + (inv.number || inv.id) : ''),
        detail: 'Amount $' + (Number(cn.total) / 100).toFixed(2) + ' — reconcile against the original invoice before closing books.',
        createdAt: new Date().toISOString() });
      notify('admin', 'Stripe credit note issued', 'Amount $' + (Number(cn.total) / 100).toFixed(2) + (inv ? ' on ' + (inv.number || inv.id) : ''));
      logActivity('Stripe credit note: $' + (Number(cn.total) / 100).toFixed(2));
      save();
      break;
    }
    case 'customer_cash_balance_transaction.created':
    case 'cash_balance.funds_available': {
      // ACH bank transfer funds landed in a customer cash balance — needs manual application if not auto-reconciled
      ctx.db.financialAlerts.push({ id: uid('fa'), kind: 'ach_funds', severity: 'info',
        title: 'ACH funds received (Stripe cash balance)',
        detail: 'Event ' + event.type + ' — if the amount does not exactly match an open invoice, apply it manually in the Stripe Dashboard (Bank transfers → Cash balance).',
        createdAt: new Date().toISOString() });
      save();
      break;
    }
  }
  save();
  json(res,200,{ received:true, type: event.type });
};

/* ================= GO-LIVE SETUP (first run on a fresh VPS deploy) =================
   Owner is asked for: live Stripe keys, Stripe Tax activation, webhook endpoint secret.
   Values are written to the git-ignored .env (never db.json, never echoed in full). */
const ENV_FILE = path.join(ROOT, '.env');

/* ---- canonical key registry: every secret the app can use, with where-to-get instructions.
       Backed by .env (chmod 600, git-ignored); managed in-app via Admin → Keys & Integrations. ---- */
const KEY_REGISTRY = [
  { env:'STRIPE_PUBLISHABLE_KEY', label:'Stripe publishable key', group:'Stripe — payments, invoicing & tax',
    pattern:/^pk_(live|test)_/,
    signup:'https://stripe.com', where:'https://dashboard.stripe.com/apikeys',
    how:'Sign up at stripe.com (test mode is free). Dashboard → Developers → API keys → copy the Publishable key. pk_live_… charges real cards; pk_test_… is for trying everything safely.' },
  { env:'STRIPE_SECRET_KEY', label:'Stripe secret key', group:'Stripe — payments, invoicing & tax',
    pattern:/^sk_(live|test)_/, secret:true,
    signup:'https://stripe.com', where:'https://dashboard.stripe.com/apikeys',
    how:'Same page (Dashboard → Developers → API keys) → Secret key → Reveal. Guard it like a password — it can move money. Only ever paste it here or into the app.' },
  { env:'STRIPE_WEBHOOK_SECRET', label:'Stripe webhook signing secret', group:'Stripe — payments, invoicing & tax',
    pattern:/^whsec_/, secret:true,
    where:'https://dashboard.stripe.com/webhooks',
    how:'Dashboard → Developers → Webhooks → Add endpoint → paste your app address + /api/stripe/webhook → choose: checkout.session.completed, invoice.paid, invoice.payment_failed, invoice.voided, invoice.marked_uncollectible, credit_note.created → copy the Signing secret (whsec_…). On a dev machine you can instead run `stripe listen --forward-to localhost:3001/api/stripe/webhook`.' },
  { env:'OPENROUTER_API_KEY', label:'OpenRouter key — free AI default', group:'AI providers (chat assistant + agent brains)',
    pattern:/^sk-or-v1-/, secret:true,
    signup:'https://openrouter.ai/', where:'https://openrouter.ai/keys',
    how:'Free: openrouter.ai → Sign in → Keys → Create Key. This is the zero-cost default that powers the website chat assistant and AI agents (free models, with daily limits).' },
  { env:'ANTHROPIC_API_KEY', label:'Claude key (Anthropic) — optional', group:'AI providers (chat assistant + agent brains)',
    pattern:/^sk-ant-/, secret:true,
    signup:'https://console.anthropic.com/', where:'https://console.anthropic.com/settings/keys',
    how:'Paid: console.anthropic.com → API keys → Create key. Higher-quality agent brains when you want them.' },
  { env:'OPENAI_API_KEY', label:'ChatGPT key (OpenAI) — optional', group:'AI providers (chat assistant + agent brains)',
    pattern:/^sk-(proj-)?[A-Za-z0-9_-]{16,}/, secret:true,
    signup:'https://platform.openai.com/', where:'https://platform.openai.com/api-keys',
    how:'Paid: platform.openai.com → API keys → Create new secret key.' },
  { env:'GEMINI_API_KEY', label:'Gemini key (Google) — optional', group:'AI providers (chat assistant + agent brains)',
    pattern:/^AIza[0-9A-Za-z_-]{20,}/, secret:true,
    signup:'https://aistudio.google.com/', where:'https://aistudio.google.com/apikey',
    how:'Has a free tier: aistudio.google.com → Get API key.' },
  { env:'CRON_SECRET', label:'Cron job secret', group:'Platform',
    pattern:/^.{16,}$/, auto:true,
    how:'Generated automatically by the installer. Protects the scheduled-maintenance endpoints if you later wire an external cron service (e.g. healthchecks.io) to /api/cron/daily and /api/cron/weekly.' },
];

function envSet(key, value){
  let lines = [];
  try { lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n'); } catch {}
  const i = lines.findIndex(l => l.startsWith(key + '='));
  const row = key + '=' + value;
  if (i >= 0) lines[i] = row; else lines.push(row);
  let persisted = true;
  try {
    fs.writeFileSync(ENV_FILE, lines.filter((l,ix) => l.trim() !== '' || ix === lines.length-1).join('\n'));
    try { fs.chmodSync(ENV_FILE, 0o600); } catch {}
    if (fs.readFileSync(ENV_FILE, 'utf8').indexOf(row) < 0) persisted = false;
  } catch { persisted = false; }
  process.env[key] = value;   // apply immediately for this process
  return persisted;
}
function envUnset(key){         // remove a key from .env and the running process
  let lines = [];
  try { lines = fs.readFileSync(ENV_FILE, 'utf8').split('\n'); } catch {}
  const next = lines.filter(l => !l.startsWith(key + '='));
  let persisted = true;
  try { fs.writeFileSync(ENV_FILE, next.join('\n')); try { fs.chmodSync(ENV_FILE, 0o600); } catch {} }
  catch { persisted = false; }
  delete process.env[key];
  return persisted;
}
let taxProbeCache = { at: 0, result: null };
async function stripeTaxProbe(){
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (!key) return { activated: null, note: 'Add Stripe keys first — then I can check Tax.' };
  if (Date.now() - taxProbeCache.at < 10 * 60 * 1000 && taxProbeCache.result) return taxProbeCache.result;
  let result;
  try {
    const s = await stripeApi('GET', '/tax/settings');
    result = { activated: !!(s && (s.defaults || s.status)), note: 'Stripe Tax is active — automatic tax applies on hosted invoices and checkout.' };
  } catch (e) {
    result = { activated: false, note: 'Stripe Tax not active — open Dashboard → Tax to activate it (manual step), then press Check again.' };
  }
  taxProbeCache = { at: Date.now(), result };
  return result;
}
routes['GET /api/golive/status'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  if (new URL(req.url, 'http://x').searchParams.get('refresh')) taxProbeCache.at = 0;   // "Check again" after activating Tax
  const envSk = process.env.STRIPE_SECRET_KEY || '';
  const tax = await stripeTaxProbe();
  const liveKeys = envSk.startsWith('sk_live');
  json(res,200,{
    mode: liveKeys ? 'live' : envSk ? 'test' : 'none',
    liveKeys, secretMasked: maskStripeKey(envSk), publishableMasked: maskStripeKey(process.env.STRIPE_PUBLISHABLE_KEY || ''),
    taxActivated: tax.activated, taxNote: tax.note,
    webhookSet: !!(process.env.STRIPE_WEBHOOK_SECRET || (ctx.db.settings.integrations && ctx.db.settings.integrations.stripe || {}).webhookSecret),
    webhookMasked: (process.env.STRIPE_WEBHOOK_SECRET || '').slice(0,10) + '…',
    allDone: liveKeys && tax.activated === true && !!(process.env.STRIPE_WEBHOOK_SECRET)
  });
};
routes['POST /api/golive/stripe-keys'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const b = await body(req);
  const pk = String(b.publishable || '').trim(), sk = String(b.secret || '').trim();
  if (!/^pk_(live|test)_/.test(pk)) return json(res,400,{ error:'Publishable key must start with pk_live_ or pk_test_.' });
  if (!/^sk_(live|test)_/.test(sk)) return json(res,400,{ error:'Secret key must start with sk_live_ or sk_test_.' });
  const ok1 = envSet('STRIPE_PUBLISHABLE_KEY', pk);
  const ok2 = envSet('STRIPE_SECRET_KEY', sk);
  if (ctx.db.settings.integrations && ctx.db.settings.integrations.stripe){ ctx.db.settings.integrations.stripe.secret = ''; ctx.db.settings.integrations.stripe.publishable = ''; }  // .env is source of truth
  taxProbeCache = { at: 0, result: null };
  logActivity('Go-live setup: Stripe keys set (' + (sk.startsWith('sk_live') ? 'LIVE' : 'test') + ') by ' + (u.name || u.email || 'owner'));
  save();
  json(res,200,{ ok:true, mode: sk.startsWith('sk_live') ? 'live' : 'test', secretMasked: maskStripeKey(sk),
    ...(ok1 && ok2 ? {} : { warning: 'Key applied to the running server but could not be persisted to .env — set it in the server environment before restarting.' }) });
};
routes['POST /api/golive/webhook-secret'] = async (req,res) => {
  const u = gate(req, res, ['owner','admin']); if (!u) return;
  const wh = String((await body(req)).secret || '').trim();
  if (!/^whsec_[A-Za-z0-9_\-]+/.test(wh)) return json(res,400,{ error:'Webhook signing secret must start with whsec_ (from Dashboard → Developers → Webhooks, or `stripe listen`).' });
  const persisted = envSet('STRIPE_WEBHOOK_SECRET', wh);
  logActivity('Go-live setup: Stripe webhook secret set by ' + (u.name || u.email || 'owner'));
  save();
  json(res,200,{ ok:true, webhookMasked: wh.slice(0,10) + '…',
    ...(persisted ? {} : { warning: 'Applied to the running server but could not be persisted to .env — set STRIPE_WEBHOOK_SECRET in the server environment before restarting.' }) });
};

/* ---- admin keys page: every secret in one place — .env-backed, validated, masked, audited ---- */
routes['GET /api/keys'] = async (req,res) => {
  if (!gate(req,res,['owner','admin'])) return;
  json(res,200,{ keys: KEY_REGISTRY.map(k => ({ env:k.env, label:k.label, group:k.group, set:!!process.env[k.env],
    masked:ctx.maskKey(process.env[k.env]), secret:!!k.secret, auto:!!k.auto, signup:k.signup || null, where:k.where || null, how:k.how })) });
};
routes['POST /api/keys'] = async (req,res) => {
  const u = gate(req,res,['owner','admin']); if (!u) return;
  const b = await body(req);
  const def = KEY_REGISTRY.find(k => k.env === b.env);
  if (!def) return json(res,400,{ error:'Unknown key: ' + String(b.env||'') });
  if (def.auto) return json(res,400,{ error:def.label + ' is managed automatically.' });
  let persisted;
  if (b.clear){
    persisted = envUnset(b.env);
    logActivity(`${u.name} cleared ${def.label} (removed from .env)`);
  } else {
    const v = String(b.value||'').trim();
    if (!v) return json(res,400,{ error:'Paste the full key value — empty values use Clear instead.' });
    if (v.includes('…')) return json(res,400,{ error:'That is the masked display value — paste the full key from the provider.' });
    if (!def.pattern.test(v)) return json(res,400,{ error:def.label + ' format not recognized (' + def.pattern.source + ').' });
    persisted = envSet(b.env, v);
    logActivity(`${u.name} set ${def.label} (${ctx.maskKey(v)})`);
  }
  json(res,200,{ ok:true, persisted, set:!!process.env[def.env], masked:ctx.maskKey(process.env[def.env]),
    ...(persisted ? {} : { warning:'Applied to the running server but could not be persisted to .env — add ' + def.env + ' to the server environment before restarting.' }) });
};


};
