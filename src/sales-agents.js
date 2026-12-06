/* sales-agents — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const crypto = require('crypto');

module.exports = function (ctx) {
const { logActivity, save, uid } = ctx;
ctx.sendEmail = sendEmail;   // hoisted: visible to modules loaded later
ctx.notify = notify;   // hoisted: visible to modules loaded later
ctx.ensurePush = ensurePush;   // hoisted: visible to modules loaded later
ctx.pushToRole = pushToRole;   // hoisted: visible to modules loaded later
ctx.pushIdentity = pushIdentity;   // hoisted: visible to modules loaded later
ctx.firstName = firstName;   // hoisted: visible to modules loaded later
ctx.agentDiscover = agentDiscover;   // hoisted: visible to modules loaded later
ctx.agentRun = agentRun;   // hoisted: visible to modules loaded later
ctx.approveQuote = approveQuote;   // hoisted: visible to modules loaded later
ctx.signContract = signContract;   // hoisted: visible to modules loaded later
ctx.stateFromCity = stateFromCity;   // hoisted: visible to modules loaded later
ctx.taxFor = taxFor;   // hoisted: visible to modules loaded later
ctx.buildQuote = buildQuote;   // hoisted: visible to modules loaded later
ctx.txItem = txItem;   // hoisted: visible to modules loaded later
ctx.consumeMaterials = consumeMaterials;   // hoisted: visible to modules loaded later
ctx.auditInventory = auditInventory;   // hoisted: visible to modules loaded later
ctx.analyzeText = analyzeText;   // hoisted: visible to modules loaded later
ctx.addInquiry = addInquiry;   // hoisted: visible to modules loaded later
ctx.calendarEvents = calendarEvents;   // hoisted: visible to modules loaded later
ctx.addEvent = addEvent;   // hoisted: visible to modules loaded later
ctx.serviceBrain = serviceBrain;   // hoisted: visible to modules loaded later
ctx.analyzeInquiry = analyzeInquiry;   // hoisted: visible to modules loaded later
ctx.respondInquiry = respondInquiry;   // hoisted: visible to modules loaded later
ctx.fireDueReminders = fireDueReminders;   // hoisted: visible to modules loaded later
ctx.daysOverdue = daysOverdue;   // hoisted: visible to modules loaded later
ctx.invPaid = invPaid;   // hoisted: visible to modules loaded later
/* ================= OUTBOUND SALES AGENT ================= */
const STAGES = ['prospect','contacted','needs-captured','quoted','negotiating','contract-sent','signed','scheduled','in-progress','complete'];

function sendEmail(to, subject, body, leadId){
  const e = { id: uid('em'), to, subject, body, leadId: leadId||null, status: 'sent', sentAt: new Date().toISOString() };
  ctx.db.emails.push(e);
  return e;
}
function sendMessage(to, channel, subject, body){   // in-app / sms / email notification to a person
  const m = { id: uid('msg'), to, channel, subject, body, status: 'sent', sentAt: new Date().toISOString() };
  ctx.db.messages.push(m); ctx.db.notifications.unshift({ id: uid('n'), channel, to, subject, status: 'sent', sentAt: m.sentAt, preview: body.slice(0,110) });
  return m;
}
function notify(to, subject, body, channels){        // respects settings.notifications
  const s = ctx.db.settings.notifications;
  if (s.inApp) sendMessage(to, 'in-app', subject, body);
  if (s.email && (!channels || channels.includes('email'))) sendMessage(to, 'email', subject, body);
  if (s.sms && (!channels || channels.includes('sms'))) sendMessage(to, 'sms', subject, body.slice(0, 160));
  /* web push mirror — ops notifications reach closed dashboards, categorized
     for lock-screen styling (approval/security/trip/payment actions + buzz) */
  if (s.inApp && /admin@linesandlogos\.com|approvalEmail/i.test(String(to))) {
    const t = (subject + ' ' + body).toLowerCase();
    const category = /secur|vulnerab|advisory/.test(t) ? 'security'
      : /approv|sign(ed|ature)?\b|po needs/.test(t) ? 'approval'
      : /trip|itinerary|hotel|crew/.test(t) ? 'trip'
      : /invoice|payment|paid|deposit/.test(t) ? 'payment'
      : /job|schedule|dispatch/.test(t) ? 'job' : 'default';
    pushToRole('admin', subject, String(body).slice(0, 160), '/dashboard.html', { category }).catch(() => {});
  }
}

/* ================= WEB PUSH (RFC 8291 aes128gcm + RFC 8292 VAPID) — zero-dependency ================= */
const hmac256 = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const hkdf1 = (prk, info, len) => hmac256(prk, Buffer.concat([info, Buffer.from([1])])).slice(0, len);   // single-block HKDF-Expand (all lens ≤ 32)
const b64u = b => Buffer.from(b).toString('base64url');

function ensurePush(){
  ctx.db.settings.push = ctx.db.settings.push || {};
  if (!Array.isArray(ctx.db.settings.push.subs)) ctx.db.settings.push.subs = [];
  if (ctx.db.settings.push.vapid && ctx.db.settings.push.vapid.publicKey) return;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  ctx.db.settings.push.vapid = {
    publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(pubJwk.x, 'base64url'), Buffer.from(pubJwk.y, 'base64url')]).toString('base64url'),
    publicJwk: pubJwk,
    privateJwk: privateKey.export({ format: 'jwk' }),
    subject: 'mailto:admin@linesandlogos.com',
    createdAt: new Date().toISOString(),
  };
  save();
}
function vapidJwt(aud){
  const v = ctx.db.settings.push.vapid;
  const h = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const pl = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: v.subject }));
  const sig = crypto.sign('sha256', Buffer.from(h + '.' + pl),
    { key: crypto.createPrivateKey({ key: v.privateJwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return h + '.' + pl + '.' + b64u(sig);
}
function encryptPush(sub, payload){                    // RFC 8291 + RFC 8188 (aes128gcm content coding)
  const uaPub = Buffer.from(sub.keys.p256dh, 'base64url');
  const authS = Buffer.from(sub.keys.auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const asPub = ecdh.getPublicKey(undefined, 'uncompressed');
  const shared = ecdh.computeSecret(uaPub);
  const prkKey = hmac256(authS, shared);               // extract with auth_secret as salt
  const ikm = hkdf1(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32);
  const salt = crypto.randomBytes(16);
  const prk = hmac256(salt, ikm);
  const cek = hkdf1(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf1(prk, Buffer.from('Content-Encoding: nonce\0'), 12);
  const plain = Buffer.concat([Buffer.from(payload), Buffer.from([2])]);   // padding delimiter, single record (rs 4096)
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, ct]);
}
async function sendPush(sub, payloadObj){
  const jwt = vapidJwt(new URL(sub.endpoint).origin);
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(sub.endpoint, { method: 'POST', signal: ctl.signal,
      headers: { 'TTL': '86400', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        'Authorization': `vapid t=${jwt}, k=${ctx.db.settings.push.vapid.publicKey}` },
      body: encryptPush(sub, JSON.stringify(payloadObj)) });
    return r.status;
  } finally { clearTimeout(t); }
}
async function pushToRole(role, title, bodyText, url, opts = {}){
  try {
    ensurePush();
    const subs = ctx.db.settings.push.subs.filter(s => s.role === role);
    if (!subs.length) return { sent: 0, subs: 0 };
    const payload = { title, body: bodyText, url: url || '/login.html',
      category: opts.category || 'default', tag: opts.tag,
      image: opts.image, silent: !!opts.silent, timestamp: Date.now(),
      actions: opts.actions, data: Object.assign({}, opts.data || {}) };
    if (opts.directionsUrl) payload.data.directionsUrl = opts.directionsUrl;
    let sent = 0; const dead = [];
    for (const s of subs) {
      try {
        const status = await sendPush(s.subscription, payload);
        if (status === 404 || status === 410) dead.push(s.subscription.endpoint);
        else if (status < 300) sent++;
      } catch { /* push service unreachable — in-app notification still landed */ }
    }
    if (dead.length) { ctx.db.settings.push.subs = ctx.db.settings.push.subs.filter(s => !dead.includes(s.subscription.endpoint)); save(); }
    return { sent, subs: subs.length, pruned: dead.length };
  } catch { return { sent: 0, error: true }; }
}
/* identity for push routes — accepts user tokens, crew portal tokens, client sign tokens, affiliate tokens */
function pushIdentity(req){
  const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!tok) return null;
  const u = ctx.db.users.find(u => u.token === tok || u.portalToken === tok);
  if (u) return { role: u.role === 'contractor' ? 'contractor' : 'admin', id: u.id };
  if (ctx.db.portals.some(p => p.token === tok)) return { role: 'contractor', id: tok.slice(0, 8) };
  const c = ctx.db.contracts.find(c => c.signToken === tok);
  if (c) return { role: 'client', id: c.id };
  const a = ctx.db.affiliates.find(a => a.token === tok);
  if (a) return { role: 'affiliate', id: a.id };
  return null;
}
function estimateQuote(lead){
  const base = { 'Full Facility': 85000, 'Gym Refresh': 30000, 'Court Restripe': 6000, 'Wall Wraps': 12000, 'Donors Wall': 15000, 'Signage & Striping': 8000, 'Playground Surfacing': 18000 };
  const b = base[lead.service] || 10000;
  const sqft = lead.sqft || 8000;
  return Math.round((b + sqft * 1.35) / 100) * 100;
}
function firstName(n){ return (n||'there').split(' ')[0]; }

function agentDiscover(){
  const pool = [
    { name: 'Principal Dana Cole', company: 'Nashville Christian Academy', service: 'Gym Refresh', email: 'dcole@nashchristian.edu', city: 'Nashville, TN' },
    { name: 'Rev. Tom Okafor', company: 'Little Rock Fellowship Church', service: 'Donors Wall', email: 't.okafor@lrfellowship.org', city: 'Little Rock, AR' },
    { name: 'AD Sheryl Vance', company: 'Birmingham City Schools', service: 'Full Facility', email: 's.vance@bhamcity.k12.al.us', city: 'Birmingham, AL' },
    { name: 'Facilities Mgr Luis Ortega', company: 'St. Louis Rec District', service: 'Playground Surfacing', email: 'l.ortega@stlrec.org', city: 'St. Louis, MO' },
    { name: 'Coach Betty Lane', company: 'Huntsville High School', service: 'Court Restripe', email: 'b.lane@huntsvillehs.org', city: 'Huntsville, AL' },
  ];
  const fresh = pool.filter(p => !ctx.db.leads.some(l => l.company === p.company));
  const made = fresh.slice(0, 2).map(p => {
    const lead = { id: uid('l'), stage: 'prospect', source: 'Outbound Agent', ...p };
    const { score, tier } = ctx.agents.scoreLead(lead);
    Object.assign(lead, { score, tier });
    ctx.db.leads.push(lead);
    addEvent(`New lead — ${lead.company}`, 'lead-new', new Date().toISOString().slice(0,10));
    logActivity(`Outbound Agent discovered new prospect: ${lead.company} (${lead.city})`);
    return lead;
  });
  save();
  return made;
}

/* one pipeline step per call — advances every lead that is eligible */
function agentRun(){
  const s = ctx.db.settings;
  if (!s.agent.enabled) return { ran: 0, reason: 'agent disabled in settings' };
  const actions = [];
  for (const lead of ctx.db.leads){
    const st = lead.stage || 'prospect';
    if (st === 'prospect'){
      lead.stage = 'contacted';
      sendEmail(lead.email, `Quick question about ${lead.company}'s facility`,
        `Hi ${firstName(lead.name)},\n\nI'm reaching out from ${s.company.name} — we handle gym floors, court striping, wall wraps and signage for schools, churches and rec facilities across a ${s.company.serviceRadiusMiles}-mile radius around Memphis.\n\nCould I ask a few quick questions about your facility's needs this year?\n\n— Outbound Sales Agent, ${s.company.name}`,
        lead.id);
      logActivity(`Outbound Agent emailed intro to ${lead.company}`);
      actions.push(`${lead.company}: prospect → contacted`);
    }
    else if (st === 'contacted'){
      lead.stage = 'needs-captured';
      lead.needs = `Surfaces: ${lead.service}; approx. ${lead.sqft||8000} sq ft; target window: next 60–90 days; budget: pending; decision maker: ${lead.name}.`;
      sendEmail(lead.email, `Thanks — a few quick questions`,
        `Hi ${firstName(lead.name)},\n\nThanks for replying! To put together an accurate, fixed-price quote I just need:\n1) Which surfaces (gym floor, courts, walls, parking)?\n2) Approximate square footage?\n3) Ideal timeframe?\n\n— ${s.company.name}`,
        lead.id);
      logActivity(`Outbound Agent captured needs for ${lead.company}`);
      actions.push(`${lead.company}: contacted → needs-captured`);
    }
    else if (st === 'needs-captured' && s.agent.autoQuote){
      lead.stage = 'quoted';
      lead.quoteAmount = estimateQuote(lead);
      sendEmail(lead.email, `Your fixed-price quote — ${lead.service}`,
        `Hi ${firstName(lead.name)},\n\nBased on your needs, here is your fixed-price quote:\n\n• Service: ${lead.service}\n• Estimate: $${lead.quoteAmount.toLocaleString()}\n• Valid: ${s.quotes.validityDays} days\n• Photo-documented completion, start to finish.\n\nHappy to walk through it any time.\n\n— ${s.company.name}`,
        lead.id);
      addEvent(`Quote sent — ${lead.company}`, 'quote-sent', new Date().toISOString().slice(0,10), { amount: lead.quoteAmount });
      if (s.quotes.requireApproval){
        notify(s.quotes.approvalEmail, `Quote approval needed: ${lead.company}`,
          `The Outbound Agent quoted ${lead.company} $${lead.quoteAmount.toLocaleString()} for ${lead.service}. Approve to move to negotiation: /agents.html`);
      }
      logActivity(`Outbound Agent quoted ${lead.company} $${lead.quoteAmount.toLocaleString()}`);
      actions.push(`${lead.company}: needs-captured → quoted ($${lead.quoteAmount.toLocaleString()})`);
    }
    else if (st === 'negotiating' && s.agent.autoNegotiate){
      lead.stage = 'contract-sent';
      const token = crypto.randomBytes(12).toString('hex');
      const deposit = Math.round((lead.quoteAmount||estimateQuote(lead)) * s.contracts.depositPct / 100);
      ctx.db.contracts.push({ id: uid('c'), leadId: lead.id, title: `${lead.service} Contract — ${lead.company}`, amount: lead.quoteAmount||estimateQuote(lead),
        status: 'sent', signToken: token,
        body: `${s.company.name} agrees to complete ${lead.service} for ${lead.company} at a fixed price of $${(lead.quoteAmount||estimateQuote(lead)).toLocaleString()}, including materials, labor, photo documentation, and a one-year touch-up warranty. Deposit: $${deposit.toLocaleString()} (${s.contracts.depositPct}%) on execution; balance net-30 after completion. Scope per the approved quote; changes require written change order. Photo & reference: Client authorizes Lines & Logos to identify Client as a business reference and to photograph and share completed work for portfolio and marketing purposes unless Client opts out in writing or via the Photo & Reference Opt-Out form (gallery.html#optout).` });
      sendEmail(lead.email, `Contract ready to sign — ${lead.service}`,
        `Hi ${firstName(lead.name)},\n\nGreat — here is your contract for e-signature. It locks the fixed price, timeline, and warranty in writing.\n\nSign here: /sign.html?token=${token}\n\n— ${s.company.name}`,
        lead.id);
      logActivity(`Outbound Agent sent contract to ${lead.company}`);
      actions.push(`${lead.company}: negotiating → contract-sent`);
    }
  }
  fireDueReminders();
  save();
  return { ran: actions.length, actions };
}

function approveQuote(leadId){
  const lead = ctx.db.leads.find(l => l.id === leadId);
  if (!lead || lead.stage !== 'quoted') return { error: 'Lead not awaiting quote approval' };
  lead.stage = 'negotiating';
  logActivity(`Owner approved quote for ${lead.company} — moving to negotiation`);
  notify(lead.email || 'client', `Next steps — ${lead.service}`,
    `Hi ${firstName(lead.name)},\n\nYour quote of $${(lead.quoteAmount||0).toLocaleString()} is approved on our side. I'd like to confirm scope and timeline — reply here and I'll have your contract ready same day.\n\n— ${s().company.name}`);
  pushToRole('client', 'Quote approved — next steps', `Your ${lead.service} quote is approved. Open your portal to confirm scope & timeline.`, '/customer.html').catch(() => {});
  save();
  return { ok: true, lead };
}
function s(){ return ctx.db.settings; }

function signContract(token, signerName, signature){
  const c = ctx.db.contracts.find(c => c.signToken === token);
  if (!c) return { error: 'Contract not found' };
  if (c.status === 'signed') return { error: 'Already signed' };
  c.status = 'signed'; c.signerName = signerName; c.signature = signature; c.signedAt = new Date().toISOString();
  addEvent(`Contract signed — ${signerName}`, 'contract-signed', new Date().toISOString().slice(0,10), { amount: c.amount });
  const lead = ctx.db.leads.find(l => l.id === c.leadId);
  if (lead) lead.stage = 'signed';
  // upsert account + create job
  let acct = ctx.db.accounts.find(a => a.name === (lead ? lead.company : c.title));
  if (!acct){ acct = { id: uid('a'), name: lead ? lead.company : 'New Account', tier: 'B', health: 'green', seats: 0, city: lead ? lead.city || 'Memphis, TN' : 'Memphis, TN' }; ctx.db.accounts.push(acct); }
  const job = { id: uid('j'), title: `${lead ? lead.service : c.title} — ${acct.name}`, accountId: acct.id, status: 'scheduled', crew: s().ops.defaultCrew,
    value: c.amount, due: new Date(Date.now() + 21*864e5).toISOString().slice(0,10) };
  ctx.db.jobs.push(job);
  // confirmation + reminders to tech AND client
  const when = new Date(Date.now() + 21*864e5).toLocaleDateString('en-US',{month:'long',day:'numeric'});
  notify(s().quotes.approvalEmail, `NEW SIGNED CONTRACT — ${acct.name}`,
    `Contract "${c.title}" signed by ${signerName} ($${c.amount.toLocaleString()}). Job ${job.id} scheduled ${when}, crew ${job.crew}.`, ['in-app','email']);
  if (lead && lead.email) notify(lead.email, `Contract signed — see you ${when}`,
    `Hi ${firstName(lead.name)},\n\nYour contract is signed and on file. Your crew (${job.crew}) arrives ${when}. We'll send a reminder before the date. — ${s().company.name}`, ['in-app','email','sms']);
  ctx.db.reminders.push({ id: uid('rm'), jobId: job.id, audience: 'tech', fireAt: new Date(Date.now() + (21*24 - s().contracts.reminderHoursBefore)*3600e3).toISOString(), subject: `Reminder: ${job.title} in ${s().contracts.reminderHoursBefore}h`, status: 'scheduled' });
  ctx.db.reminders.push({ id: uid('rm'), jobId: job.id, audience: 'client', fireAt: new Date(Date.now() + (21*24 - s().contracts.reminderHoursBefore)*3600e3).toISOString(), subject: `Reminder: ${job.title} — crew arrives ${when}`, status: 'scheduled' });
  logActivity(`Contract signed by ${signerName} — job created & reminders scheduled`);
  save();
  return { ok: true, contract: c, job };
}
/* ================= TAX ENGINE =================
 * Estimated combined state + average local sales/use tax for the job's location.
 * Rates are refreshed from QuickBooks Tax Service when the QBO integration is
 * connected (settings.integrations.quickbooks); otherwise this built-in table is
 * used and every quote carries the "estimate" disclaimer. */
const TAX_RATES = {   // state → { rate (% combined avg), name }
  TN: { rate: 9.55, name: 'Tennessee' },  MS: { rate: 7.07, name: 'Mississippi' },
  AR: { rate: 9.45, name: 'Arkansas' },   AL: { rate: 9.24, name: 'Alabama' },
  MO: { rate: 8.36, name: 'Missouri' },   KY: { rate: 6.00, name: 'Kentucky' },
  LA: { rate: 9.55, name: 'Louisiana' },  IL: { rate: 8.82, name: 'Illinois' },
  GA: { rate: 7.35, name: 'Georgia' },    IN: { rate: 7.00, name: 'Indiana' },
  OK: { rate: 8.98, name: 'Oklahoma' },   TX: { rate: 8.20, name: 'Texas' },
  OH: { rate: 7.24, name: 'Ohio' },       KS: { rate: 8.70, name: 'Kansas' },
  IA: { rate: 6.94, name: 'Iowa' },       FL: { rate: 7.02, name: 'Florida' },
};
ctx.TAX_RATES = TAX_RATES;
const CITY_STATE = {  // service-footprint cities → state (400-mile radius + edge metros)
  memphis:'TN', bartlett:'TN', collierville:'TN', cordova:'TN', germantown:'TN', nashville:'TN', 'jackson, tn':'TN', knoxville:'TN', chattanooga:'TN', clarksville:'TN', murfreesboro:'TN', dyersburg:'TN',
  southaven:'MS', 'olive branch':'MS', oxford:'MS', tupelo:'MS', 'jackson, ms':'MS', hattiesburg:'MS', meridian:'MS', gulfport:'MS',
  jonesboro:'AR', 'little rock':'AR', conway:'AR', 'pine bluff':'AR', fayetteville:'AR', rogers:'AR', 'fort smith':'AR', texarkana:'AR', 'hot springs':'AR',
  birmingham:'AL', huntsville:'AL', montgomery:'AL', mobile:'AL', tuscaloosa:'AL', decatur:'AL', florence:'AL', auburn:'AL', dothan:'AL',
  'st. louis':'MO', 'st louis':'MO', 'cape girardeau':'MO', springfield:'MO', columbia:'MO', 'jefferson city':'MO', joplin:'MO', 'kansas city':'MO',
  paducah:'KY', louisville:'KY', lexington:'KY', 'bowling green':'KY', owensboro:'KY', murray:'KY',
  'new orleans':'LA', 'baton rouge':'LA', shreveport:'LA', lafayette:'LA', monroe:'LA',
  carbondale:'IL', springfieldil:'IL', peoria:'IL', bloomington:'IL',
  atlanta:'GA', 'columbus, ga':'GA', indianapolis:'IN', evansville:'IN', tulsa:'OK', 'oklahoma city':'OK', cincinnati:'OH', dallas:'TX', 'fort worth':'TX', wichita:'KS',
};
function stateFromCity(city){
  const c = (city || '').toLowerCase().trim();
  const stMatch = c.match(/,\s*([a-z]{2})$/);
  if (stMatch && TAX_RATES[stMatch[1].toUpperCase()]) return stMatch[1].toUpperCase();
  if (CITY_STATE[c]) return CITY_STATE[c];
  const bare = c.split(',')[0].trim();
  if (CITY_STATE[bare]) return CITY_STATE[bare];
  return 'TN';   // home state default
}
function taxFor(city){
  const st = stateFromCity(city);
  const t = TAX_RATES[st];
  return { state: st, stateName: t.name, rate: t.rate,
    source: (ctx.db.settings.integrations && ctx.db.settings.integrations.quickbooks.connected && ctx.db.settings.integrations.quickbooks.syncTax) ? 'quickbooks' : 'builtin-table' };
}

/* ================= PRICING / QUOTING AGENT ================= */
/* service catalog: materials $/sqft, crew size, productivity sqft/day */
const SERVICES = {
  refinish:   { label:'Gym Floor Refinish',      materialPerSqft: 2.25, crew: 4, prodPerDay: 2500, minDays: 2 },
  restripe:   { label:'Court Restripe',          materialPerSqft: 0.35, crew: 2, prodPerDay: 12000, minDays: 0.5 },
  wallwrap:   { label:'Wall Wrap / Graphics',    materialPerSqft: 3.40, crew: 2, prodPerDay: 600, minDays: 1 },
  donorswall: { label:'Donors Wall',             materialPerSqft: 4.50, crew: 3, prodPerDay: 80, minDays: 3, flatMaterials: 900 },
  signage:    { label:'Signage & Parking Striping', materialPerSqft: 0.10, crew: 2, prodPerDay: 20000, minDays: 1, flatMaterials: 800 },
  playground: { label:'Playground Surfacing',    materialPerSqft: 2.80, crew: 3, prodPerDay: 1500, minDays: 1 },
};
ctx.SERVICES = SERVICES;

function buildQuote(input){
  const P = ctx.db.settings.pricing, Q = ctx.db.settings.quotes;
  const svc = SERVICES[input.service] || SERVICES.refinish;
  const sqft = Math.max(200, +input.sqft || 8000);
  const miles = Math.max(0, +input.miles || 0);            // one-way from Memphis
  const days = Math.max(svc.minDays, Math.ceil(sqft / svc.prodPerDay));
  const crew = svc.crew;
  const trucks = Math.ceil(crew / P.truckCapacity);
  // labor
  const labor = crew * days * P.crewDayRate;
  // materials
  const materials = Math.round(sqft * svc.materialPerSqft + (svc.flatMaterials || 0));
  // travel — fuel/deprecation round-trip per truck
  const travel = Math.round(miles * 2 * P.mileageRate * trucks);
  // lodging — crew stays over only if job is far enough to warrant it
  const nights = miles > 60 ? Math.max(0, days - 0) : 0;   // one hotel night per crew day on the road
  const hotel = nights * crew * P.hotelNightly;
  const perDiem = days * crew * P.perDiemPerPersonDay;
  const subtotal = labor + materials + travel + hotel + perDiem;
  const margin = Math.round(subtotal * (Q.marginPct || 35) / 100);
  const total = subtotal + margin;
  /* location-aware sales tax on the quoted total */
  const t = taxFor(input.city || input.state || 'Memphis, TN');
  const taxAmount = ctx.db.settings.tax && ctx.db.settings.tax.enabled ? Math.round(total * t.rate / 100) : 0;
  const grandTotal = total + taxAmount;
  return {
    service: svc.label, sqft, miles, days, crew, trucks, nights,
    lineItems: [
      { label:`Labor — ${crew} crew × ${days} day${days>1?'s':''} × $${P.crewDayRate}/day`, amount: labor },
      { label:`Materials — ${sqft.toLocaleString()} sq ft × $${svc.materialPerSqft}/sq ft${svc.flatMaterials?` + $${svc.flatMaterials} hardware`:''}`, amount: materials },
      { label:`Travel — ${miles} mi one-way × 2 × $${P.mileageRate}/mi × ${trucks} truck${trucks>1?'s':''}`, amount: travel },
      ...(nights ? [{ label:`Hotel — ${nights} night${nights>1?'s':''} × ${crew} rooms × $${P.hotelNightly}/night`, amount: hotel }] : []),
      { label:`Per diem — ${crew} crew × ${days} day${days>1?'s':''} × $${P.perDiemPerPersonDay}/day`, amount: perDiem },
      { label:`Margin (${Q.marginPct || 35}%)`, amount: margin },
      ...(taxAmount ? [{ label:`Estimated sales tax — ${t.stateName} (${t.rate}% combined)`, amount: taxAmount, tax: true }] : []),
    ],
    subtotal, margin, total,
    taxState: t.state, taxStateName: t.stateName, taxRate: t.rate, taxAmount, grandTotal, taxSource: t.source,
    taxDisclaimer: (ctx.db.settings.tax && ctx.db.settings.tax.disclaimer) || '',
  };
}

/* ================= INVENTORY AGENT ================= */
/* materials consumed per service: itemId → qty per sq ft (or flat per job) */
const CONSUMPTION = {
  refinish:   [ { item:'inv2', perSqft:0.022 }, { item:'inv1', perSqft:0.008 } ],
  restripe:   [ { item:'inv1', perSqft:0.012 }, { item:'inv4', perSqft:0.0008 } ],
  wallwrap:   [ { item:'inv3', perSqft:1.0 } ],
  donorswall: [ { item:'inv5', perSqft:0.02 }, { item:'inv6', flat:3 } ],
  signage:    [ { item:'inv1', perSqft:0.004 }, { item:'inv6', flat:2 } ],
  playground: [ { item:'inv7', perSqft:1.0 }, { item:'inv1', perSqft:0.03 } ],
};
ctx.CONSUMPTION = CONSUMPTION;

function txItem(item, delta, reason, jobId){
  item.stock = Math.round((item.stock + delta) * 100) / 100;
  ctx.db.inventoryTx.unshift({ id: uid('tx'), itemId: item.id, delta, reason, jobId: jobId || null, at: new Date().toISOString(), stockAfter: item.stock });
}

/* deduct materials for a job/quote; flags anything that drops below reorder point */
function consumeMaterials(service, sqft, jobId){
  const plan = CONSUMPTION[service] || [];
  const used = [];
  for (const line of plan){
    const item = ctx.db.inventory.find(i => i.id === line.item); if (!item) continue;
    const qty = Math.round(((line.perSqft || 0) * sqft + (line.flat || 0)) * 100) / 100;
    if (qty <= 0) continue;
    txItem(item, -qty, `Consumed — ${SERVICES[service] ? SERVICES[service].label : service} (${sqft.toLocaleString()} sq ft)`, jobId);
    used.push({ item: item.name, qty, unit: item.unit });
    if (ctx.db.settings.inventory.consumptionAlerts && item.stock <= item.reorderPoint)
      notify(ctx.db.settings.quotes.approvalEmail, `Low stock: ${item.name}`, `${item.name} is at ${item.stock} ${item.unit} after job consumption (reorder point ${item.reorderPoint}).`, ['in-app']);
  }
  return used;
}

/* audit stock vs reorder points → auto purchase orders + alerts (when enabled) */
function auditInventory(){
  const s = ctx.db.settings.inventory;
  const low = ctx.db.inventory.filter(i => i.stock <= i.reorderPoint);
  const pos = [];
  for (const item of low){
    const qty = Math.max(item.reorderPoint * 2 - item.stock, 10);
    notify(ctx.db.settings.quotes.approvalEmail, `Inventory alert: ${item.name}`, `${item.name} at ${item.stock} ${item.unit} (reorder point ${item.reorderPoint}). ${s.autoReorder ? 'Purchase order drafted.' : 'Reorder disabled in settings.'}`, ['in-app','email']);
    logActivity(`Inventory Agent flagged low stock: ${item.name} (${item.stock} ${item.unit})`);
    if (s.autoReorder){
      /* Procurement Agent sources best price + ship date and drafts the PO to the approvals queue */
      const r = ctx.draftProcurement([{ material: item.name, qty }], { reason: 'reorder-point' });
      pos.push(...r.pos);
      logActivity(`Inventory Agent flagged ${qty} ${item.unit} of ${item.name} → Procurement Agent sourcing (${r.pos.length ? 'PO drafted to approvals' : 'open PO already covers it'})`);
    }
  }
  save();
  return { low: low.map(i => ({ name: i.name, stock: i.stock, unit: i.unit, reorderPoint: i.reorderPoint })), purchaseOrders: pos };
}

/* ================= INQUIRY + CS AGENT ================= */
function analyzeText(msg){
  const m = (msg||'').toLowerCase(); let intent = 'general', reply = '';
  if (/price|quote|cost|estimate|bid/.test(m)) { intent = 'pricing';
    reply = 'Thanks for reaching out! The fastest path is an instant line-item quote at quotes.html — tell us the service type, approximate square footage, and your city (we serve a 400-mile radius around Memphis) and our Pricing Agent will email you a fixed price within minutes.'; }
  else if (/status|when.*(start|finish|done)|schedule|job update/.test(m)) { intent = 'job-status';
    reply = 'Happy to check! Reply with the email you booked with and we\'ll pull up your job status, crew assignment, and dates right away.'; }
  else if (/walk ?through|site visit|measure/.test(m)) { intent = 'walkthrough';
    reply = 'We can schedule a free walkthrough — laser measurements, photos, and a fixed quote within 48 hours. What days work best for your facility?'; }
  else if (/complaint|unhappy|problem|issue|wrong|damage/.test(m)) { intent = 'support';
    reply = 'I\'m sorry to hear that — a team lead will personally review this and respond within one business day. If urgent, call info@linesandlogos.team.'; }
  else if (/human|person|call me|speak/.test(m)) { intent = 'handoff';
    reply = 'No problem — I\'ve flagged this for the team. Someone will reply by email or phone within one business day.'; }
  else reply = 'Thanks for contacting Lines & Logos! We handle gym floors, court striping, wall wraps, donors walls, and signage across a 400-mile radius of Memphis. Tell us a bit about your facility and we\'ll take it from there.';
  const neg = /complaint|unhappy|problem|issue|wrong|damage|terrible|bad/.test(m);
  return { intent, sentiment: neg ? 'negative' : 'positive', reply };
}
function addInquiry(source, name, email, message, extra){
  const a = analyzeText(message);
  const q = { id: uid('in'), source, name: name||'Anonymous', email: email||'', message, intent: a.intent,
    sentiment: a.sentiment, reply: a.reply, status: 'analyzed', createdAt: new Date().toISOString(), ...(extra||{}) };
  ctx.db.inquiries.unshift(q); save(); return q;
}

/* ================= CALENDAR AGGREGATOR ================= */
function calendarEvents(){
  const ev = [];
  const day = iso => iso ? iso.slice(0,10) : null;
  for (const j of ctx.db.jobs) if (j.due) ev.push({ date: day(j.due), title: 'Job: ' + j.title, type: 'job', meta: `${j.status} · ${j.crew||'unassigned'}` });
  for (const l of ctx.db.leads){ if (l.createdAt) ev.push({ date: day(l.createdAt), title: 'New lead: ' + l.company, type: 'lead' }); }
  for (const q of ctx.db.quoteRequests) if (q.createdAt) ev.push({ date: day(q.createdAt), title: `Quote sent: ${q.service} — ${q.name}`, type: 'quote', meta: '$' + q.total.toLocaleString() });
  for (const c of ctx.db.contracts){
    if (c.signedAt) ev.push({ date: day(c.signedAt), title: 'Contract signed: ' + c.title, type: 'contract', meta: c.signerName });
    else ev.push({ date: day(new Date().toISOString()), title: 'Contract sent (awaiting signature): ' + c.title, type: 'contract' });
  }
  for (const po of ctx.db.purchaseOrders){
    ev.push({ date: day(po.createdAt), title: 'Materials ordered: ' + (po.vendor||'supplier'), type: 'order', meta: '$' + (po.total||0).toLocaleString() });
    if (po.shipEta && po.status !== 'delivered') ev.push({ date: day(po.shipEta), title: 'Shipping ETA: ' + (po.items||[]).map(i=>i.name).join(', '), type: 'shipping', meta: po.status || 'ordered', poId: po.id });
    if (po.deliveredAt) ev.push({ date: day(po.deliveredAt), title: 'Materials delivered: ' + (po.vendor||''), type: 'shipping' });
  }
  for (const r of ctx.db.reminders) if (r.fireAt) ev.push({ date: day(r.fireAt), title: r.subject, type: 'reminder', meta: r.audience });
  for (const e of (ctx.db.events||[])) ev.push(e);
  return ev.sort((a,b) => (a.date||'').localeCompare(b.date||''));
}

/* ================= INQUIRY + SERVICE AGENTS, CALENDAR, REVIEWS, GALLERY ================= */
function addEvent(title, type, at, meta){
  const ev = { id: uid('ev'), title, type, at, meta: meta || {} };
  ctx.db.events.push(ev);
  /* event notifications — interviews, orders, shipments, deliveries, walkthroughs, jobs ping the admin dashboard */
  if (['interview','shipping','order','walkthrough','delivery','job'].includes(type))
    ctx.db.notifications.push({ id: uid('n'), channel: 'in-app', to: ctx.db.settings.quotes.approvalEmail,
      subject: `Calendar: ${title}`, status: 'sent', sentAt: new Date().toISOString(),
      preview: `${type} — ${at}${ev.meta.time ? ' at ' + ev.meta.time : ''}` });
  return ev;
}

/* tiny rule-based customer-service brain — shared by chat + inquiry replies */
function serviceBrain(text){
  const t = (text||'').toLowerCase();
  if (/walk[\s-]?through|site visit|come (see|look)|book.*(visit|walkthrough)|schedule.*(visit|walkthrough)/.test(t))
    return { service:'scheduling', reply:'Happy to set that up — I can queue a site walkthrough for you. Tell me your city and preferred day (weekday mornings or afternoons work best), and the team will confirm the exact time within one business day.' };
  if (/remember that/i.test(text || '')){
    const fact = ctx.rememberFact(String(text).replace(/^.*?remember that\s*/i, ''), 'chat');
    return { service:'memory', reply: fact ? 'Noted — I\'ll keep that on file and bring it up when it\'s relevant. Say "what do you remember" anytime to see what I know.' : 'Tell me a bit more and I\'ll record it.' };
  }
  if (/what do you (know|remember)|recall|memory bank/i.test(t)){
    const found = ctx.memorySearch(text || '');
    return { service:'memory', reply: found.length ? 'Here\'s what I have on file:\n' + found.map(f => '• ' + f.text).join('\n') : 'Nothing on file about that yet — as work happens (jobs, vendors, decisions), I record durable facts automatically.' };
  }
  if (/(charge|transaction|expens|spend)/.test(t) && /(what|why|explain|which|who)/.test(t)){
    const found = ctx.spendLookup(text || '');
    return { service:'finance', reply: found ? `Here's what I found in the books: ${found}. Say the word and I'll flag any of these for review.` : 'I couldn\'t match that to a recorded expense or payment — give me the amount (e.g. "$214.50") or the vendor name and I\'ll dig again.' };
  }
  const service = /refinish|sand|finish/.test(t) ? 'gym floor refinishing'
    : /stripe|line/.test(t) ? 'court striping'
    : /wrap|vinyl|mural|wall/.test(t) ? 'wall wraps & graphics'
    : /donor/.test(t) ? 'donors walls'
    : /sign|parking/.test(t) ? 'signage & parking-lot striping'
    : /playground/.test(t) ? 'playground surfacing' : 'facility branding';
  const sqft = (t.match(/(\d[\d,]{2,})\s*(sq\s?ft|square feet)/) || [])[1];
  const city = (t.match(/(memphis|nashville|little rock|jackson|birmingham|st\.? louis|huntsville|atlanta|new orleans|louisville|tupelo|jonesboro|paducah)/) || [])[1];
  const urgent = /urgent|asap|immediately|emergency|before .*season/.test(t);
  const sentiment = /(terrible|awful|worst|furious|angry|disappointed|unacceptable)/.test(t) ? 'negative'
    : /(love|great|amazing|excellent|perfect|thanks|thank you)/.test(t) ? 'positive' : 'neutral';
  let reply = `Thanks for reaching out! Based on what you've described, that sounds like a ${service} project`;
  if (city) reply += ` in ${city} — that's inside our 400-mile service area`;
  if (sqft) reply += ` at roughly ${sqft} sq ft`;
  reply += `. Your best next step is our instant-quote page (quotes.html) for a fixed line-item price, or reply here and I'll route it to a specialist${urgent ? ' — I flagged your request as time-sensitive' : ''}.`;
  return { service, sqft: sqft || null, city: city || null, urgent, sentiment, reply };
}

function analyzeInquiry(iq){
  const a = serviceBrain(iq.message);
  iq.sentiment = a.sentiment;
  iq.intent = a.service;
  iq.urgency = a.urgent ? 'high' : 'normal';
  iq.extracted = { service: a.service, sqft: a.sqft, city: a.city };
  iq.reply = a.reply;
  iq.status = 'analyzed';
  logActivity(`Inquiry Agent analyzed inquiry from ${iq.name}: ${a.service} (${a.sentiment})`);
}
async function respondInquiry(iq){
  if (iq.status === 'new') analyzeInquiry(iq);
  let reply = iq.reply;
  const ai = await ctx.aiAssist('inbox', { system:'You are the customer-care agent for Lines & Logos, a Memphis TN gym-floor and athletic-branding company. Rewrite the reply: keep every fact, be warm and concise, never invent prices, certifications, or dates.',
    user:`Customer ${iq.name} (${iq.email || 'no email'}, ${iq.source || 'website'}) wrote: "${iq.message}"

Draft reply:
${reply}

Rewrite the reply.`, maxTokens: 350 });
  if (!ai.simulated && ai.text){ reply = ai.text; iq.reply = reply; iq.aiAssisted = ai.provider; }
  if (iq.email) sendEmail(iq.email, `Re: your Lines & Logos inquiry`, reply, null);
  iq.status = 'replied'; iq.repliedAt = new Date().toISOString();
  logActivity(`Inquiry Agent responded to ${iq.name} (${iq.source})${ai.simulated ? '' : ` — AI-polished via ${ai.provider}`}`);
}

function fireDueReminders(){
  const now = new Date().toISOString();
  for (const r of ctx.db.reminders.filter(r => r.status === 'scheduled' && r.fireAt <= now)){
    r.status = 'sent'; r.sentAt = now;
    const job = ctx.db.jobs.find(j => j.id === r.jobId);
    notify(r.audience === 'tech' ? s().quotes.approvalEmail : (job ? job.title.split(' — ')[1] : 'client'), r.subject,
      `${r.subject}. Job: ${job ? job.title : ''}. Crew: ${job ? job.crew : ''}.`, ['in-app','email','sms']);
    logActivity(`Reminder fired (${r.audience}): ${r.subject}`);
  }
}
function daysOverdue(inv){ const due = new Date(inv.dueDate || inv.issued); return Math.floor((Date.now() - due.getTime()) / 864e5); }
function invPaid(id){ return ctx.db.payments.filter(p => p.invoiceId === id).reduce((s,p) => s + p.amount, 0); }


};
