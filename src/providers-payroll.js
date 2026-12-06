/* providers-payroll — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function (ctx) {
const { AGENT_CATALOG, ROOT, addEvent, affLedger, affPct, body, collRoutes, draftProcurement, empName, firstName, introEmailBody, json, logActivity, materialsForJob, notify, prospectScout, routes, save, sendEmail, uid } = ctx;
ctx.aiAssist = aiAssist;   // hoisted: visible to modules loaded later
ctx.crewByToken = crewByToken;   // hoisted: visible to modules loaded later
ctx.isClockedIn = isClockedIn;   // hoisted: visible to modules loaded later
ctx.payrollSummary = payrollSummary;   // hoisted: visible to modules loaded later
ctx.affiliateDashboard = affiliateDashboard;   // hoisted: visible to modules loaded later
/* ================= AI PROVIDERS (BYOK) — owner-managed keys, per-agent routing, per-key rate limits ================= */
const AI_PRESETS = [
  { id:'openrouter',   name:'OpenRouter',            type:'openai',   baseUrl:'https://openrouter.ai/api/v1',    models:['meta-llama/llama-3.3-70b-instruct:free','deepseek/deepseek-chat-v3-0324:free'], free:true,  note:'Zero-cost default: :free models, first is used with the second as fallback. Free tier has daily request limits — watch usage on the AI Providers panel.' },
  { id:'anthropic',    name:'Claude (Anthropic)',    type:'anthropic',baseUrl:'https://api.anthropic.com/v1',     models:['claude-sonnet-4-5'] },
  { id:'openai',       name:'ChatGPT (OpenAI)',      type:'openai',   baseUrl:'https://api.openai.com/v1',        models:['gpt-4o-mini'] },
  { id:'gemini',       name:'Gemini (Google)',       type:'gemini',   baseUrl:'https://generativelanguage.googleapis.com/v1beta', models:['gemini-2.0-flash'] },
  { id:'copilot',      name:'GitHub Copilot',        type:'openai',   baseUrl:'https://api.githubcopilot.com',    models:['gpt-4o'],                       note:'Experimental — requires a Copilot OAuth token' },
  { id:'venice',       name:'Venice.ai',             type:'openai',   baseUrl:'https://api.venice.ai/api/v1',     models:['llama-3.3-70b'] },
  { id:'zai',          name:'Z.ai (GLM)',            type:'openai',   baseUrl:'https://api.z.ai/api/paas/v4',     models:['glm-4.5-air'] },
  { id:'tasker',       name:'Tasker',                type:'openai',   baseUrl:'https://api.tasker.ai/v1',         models:['default'],                      note:'Confirm endpoint from your Tasker account' },
  { id:'nemus',        name:'Nemus.ai',              type:'openai',   baseUrl:'https://api.nemus.ai/v1',          models:['default'],                      note:'Confirm endpoint from your Nemus account' },
  { id:'numes',        name:'Numes.ai',              type:'openai',   baseUrl:'https://api.numes.ai/v1',          models:['default'],                      note:'Confirm endpoint from your Numes account' },
  { id:'agnes',        name:'Agnes',                 type:'openai',   baseUrl:'https://api.agnes.ai/v1',          models:['default'],                      note:'Confirm endpoint from your Agnes account' },
  { id:'alliteration', name:'Alliteration.ai',       type:'openai',   baseUrl:'https://api.alliteration.ai/v1',   models:['default'],                      note:'Confirm endpoint from your Alliteration account' },
  { id:'localhf',      name:'Local model (this machine)', type:'local', baseUrl:'http://127.0.0.1:11540/v1',      models:['local-model'], free:true,      note:'Runs full GGUF tensor weights on this machine via llama.cpp (llama-server). Manage in Admin → Settings → AI Providers → Local model panel. Shared hosting cannot run local models — needs a VPS.' },
  { id:'selfhost',     name:'Self-hosted (Llama / LM Studio)', type:'openai', baseUrl:'http://localhost:1234/v1', models:['local-model'],              note:'Any OpenAI-compatible local endpoint' },
];
const maskKey = k => !k ? '' : (k.length <= 8 ? '••••' + k.slice(-2) : k.slice(0,4) + '…' + k.slice(-4));
ctx.maskKey = maskKey;
const aiProviders = () => (ctx.db.settings.aiProviders ||= []);
const aiRouting   = () => (ctx.db.settings.agentRouting ||= {});
function aiUsageToday(){
  const u = (ctx.db.settings.aiUsage ||= { date:'', byProvider:{} });
  const today = new Date().toISOString().slice(0,10);
  if (u.date !== today){ u.date = today; u.byProvider = {}; }
  return u;
}
const aiBuckets = new Map();  // in-memory per-key RPM buckets: {count, reset}
function aiRateOk(p){
  const rpm = p.rpm || 60, now = Date.now();
  let b = aiBuckets.get(p.id);
  if (!b || now > b.reset){ b = { count:0, reset: now + 60000 }; aiBuckets.set(p.id, b); }
  if (b.count >= rpm) return false;
  b.count++;
  return true;
}
function aiUsageAdd(p, tokens, ok){
  const e = aiUsageToday().byProvider[p.id] ||= { requests:0, tokens:0, errors:0 };
  e.requests++; e.tokens += tokens || 0; if (!ok) e.errors++;
}
/* Env-backed provider keys: when a key is set in .env (via the installer or Admin → Keys),
   the matching AI provider uses it without storing anything in the database. */
const AI_ENV_KEY = { openrouter:'OPENROUTER_API_KEY', anthropic:'ANTHROPIC_API_KEY', openai:'OPENAI_API_KEY', gemini:'GEMINI_API_KEY' };
const providerKey = p => (p.apiKey && String(p.apiKey).trim()) ? p.apiKey : (AI_ENV_KEY[p.id] ? (process.env[AI_ENV_KEY[p.id]] || '') : '');

function aiCandidates(agentKey){   // fixed-mode provider first, then explicit fallbacks, then auto order: default → free → rest
  const list = aiProviders().filter(p => p.enabled && (providerKey(p) || p.type === 'local')).map(p => ({ ...p, apiKey: providerKey(p) }));
  if (!list.length) return [];
  const r = aiRouting()[agentKey] || {};
  const pick = id => list.find(p => p.id === id);
  const order = [];
  if (r.mode === 'fixed' && r.providerId && pick(r.providerId)) order.push(pick(r.providerId));
  for (const id of r.fallbackIds || []) if (pick(id) && !order.includes(pick(id))) order.push(pick(id));
  const rest = list.filter(p => !order.includes(p))
    .sort((a,b) => ((b.isDefault?1:0)-(a.isDefault?1:0)) || ((b.free?1:0)-(a.free?1:0)));
  return order.concat(rest);
}
async function aiCallProvider(p, { system, user, maxTokens }){
  const model = (p.models && p.models[0]) || 'default';
  const headers = { 'Content-Type':'application/json' };
  let url, payload;
  if (p.type === 'anthropic'){
    headers['x-api-key'] = p.apiKey; headers['anthropic-version'] = '2023-06-01';
    url = (p.baseUrl || 'https://api.anthropic.com/v1') + '/messages';
    payload = { model, max_tokens: maxTokens || 512, system: system || 'You are a helpful assistant.', messages:[{ role:'user', content:user }] };
  } else if (p.type === 'gemini'){
    url = `${p.baseUrl || 'https://generativelanguage.googleapis.com/v1beta'}/models/${model}:generateContent?key=${p.apiKey}`;
    payload = { contents:[{ parts:[{ text:(system ? system + '\n\n' : '') + user }] }], generationConfig:{ maxOutputTokens: maxTokens || 512 } };
  } else {
    headers['Authorization'] = 'Bearer ' + p.apiKey;
    url = (p.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions';
    payload = { model, messages:[ { role:'system', content:system || 'You are a helpful assistant.' }, { role:'user', content:user } ], max_tokens: maxTokens || 512 };
  }
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { method:'POST', headers, body: JSON.stringify(payload), signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j && j.error && (j.error.message || j.error)) || ('HTTP ' + r.status));
    let text = '', tokens = maxTokens || 0;
    if (p.type === 'anthropic'){ text = (j.content || []).map(c => c.text || '').join(''); tokens = (j.usage && j.usage.output_tokens) || tokens; }
    else if (p.type === 'gemini'){ text = (((j.candidates || [])[0] || {}).content || { parts:[] }).parts.map(x => x.text || '').join(''); tokens = (j.usageMetadata && j.usageMetadata.candidatesTokenCount) || tokens; }
    else { text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || ''; tokens = (j.usage && j.usage.completion_tokens) || tokens; }
    if (!text || !text.trim()) throw new Error('empty completion');
    return { text: text.trim(), tokens };
  } finally { clearTimeout(to); }
}
async function aiAssist(agentKey, { system, user, maxTokens }){
  const cands = aiCandidates(agentKey);
  if (!cands.length) return { simulated:true, text:null, provider:null, reason:'No enabled AI provider with a key — add one in Admin → Settings → AI Providers (agents run on built-in heuristics meanwhile)' };
  const errors = [];
  for (const p of cands){
    if (!aiRateOk(p)){ aiUsageAdd(p, 0, false); errors.push(p.name + ': rate limited'); continue; }
    try {
      const out = await aiCallProvider(p, { system, user, maxTokens });
      aiUsageAdd(p, out.tokens, true);
      return { simulated:false, text: out.text, provider: p.name, model: (p.models || [])[0] || '', tokens: out.tokens };
    } catch (e){ aiUsageAdd(p, 0, false); errors.push(p.name + ': ' + String(e.message || e).slice(0,120)); }
  }
  return { simulated:true, text:null, provider:null, reason:'All providers failed/limited — ' + errors.join('; ') };
}
const aiProviderPublic = p => ({ id:p.id, name:p.name, type:p.type, baseUrl:p.baseUrl, models:p.models || [], enabled:!!p.enabled, isDefault:!!p.isDefault, free:!!p.free, rpm:p.rpm || 60, note:p.note || '', hasKey:!!providerKey(p), keyMasked:maskKey(providerKey(p)), keySource:p.apiKey ? 'app' : (providerKey(p) ? 'env' : 'none'), createdAt:p.createdAt || null });

/* ---- AI provider routes (staff-gated by the central role gate) ---- */
routes['GET /api/ai/providers'] = async (req,res) => json(res,200,{ presets: AI_PRESETS, providers: aiProviders().map(aiProviderPublic), defaultId: (aiProviders().find(p => p.isDefault) || {}).id || null });
routes['POST /api/ai/providers'] = async (req,res) => {   // add or update (upsert by id); empty/masked apiKey keeps existing
  const b = await body(req);
  const list = aiProviders();
  let p = b.id ? list.find(x => x.id === b.id) : null;
  if (!p){
    const preset = AI_PRESETS.find(x => x.id === b.preset);
    p = { id: b.id || b.preset || ('ai' + Date.now().toString(36)), createdAt: new Date().toISOString() };
    if (preset) Object.assign(p, { name:preset.name, type:preset.type, baseUrl:preset.baseUrl, models:preset.models.slice(), free:!!preset.free, note:preset.note });
    list.push(p);
  }
  if (b.name != null) p.name = b.name;
  if (b.type) p.type = b.type;
  if (b.baseUrl != null) p.baseUrl = b.baseUrl;
  if (b.models != null) p.models = Array.isArray(b.models) ? b.models : String(b.models).split(',').map(s => s.trim()).filter(Boolean);
  if (b.enabled != null) p.enabled = !!b.enabled;
  if (b.rpm != null) p.rpm = Math.max(1, Math.min(100000, parseInt(b.rpm, 10) || 60));
  if (b.apiKey && !b.apiKey.includes('…')) p.apiKey = b.apiKey;
  if (b.isDefault){ list.forEach(x => x.isDefault = false); p.isDefault = true; }
  if (!list.some(x => x.isDefault) && p.enabled && p.apiKey) p.isDefault = true;
  save();
  json(res,200, aiProviderPublic(p));
};
routes['DELETE /api/ai/providers'] = async (req,res) => {
  const b = await body(req); const list = aiProviders();
  const i = list.findIndex(x => x.id === b.id);
  if (i < 0) return json(res,404,{ error:'Provider not found' });
  const [gone] = list.splice(i,1);
  save();
  json(res,200,{ deleted: gone.id });
};
routes['POST /api/ai/providers/test'] = async (req,res) => {
  const b = await body(req); const p = aiProviders().find(x => x.id === b.id);
  if (!p) return json(res,404,{ error:'Provider not found' });
  const t0 = Date.now();
  const out = await aiAssist('__test__', { system:'You are a connectivity test.', user:'Reply with exactly: ok', maxTokens: 16 });
  json(res,200, out.simulated
    ? { ok:false, simulated:true, reason: out.reason, latencyMs: Date.now()-t0 }
    : { ok:true, provider: out.provider, model: out.model, latencyMs: Date.now()-t0, text: out.text.slice(0,80) });
};
routes['GET /api/ai/routing'] = async (req,res) => json(res,200,{ agents: AGENT_CATALOG.map(a => ({ key:a.key, name:a.name, auto:!!a.auto })), routing: aiRouting(), providers: aiProviders().filter(p => p.enabled).map(p => ({ id:p.id, name:p.name, hasKey:!!p.apiKey })) });
routes['POST /api/ai/routing'] = async (req,res) => {
  const b = await body(req); const r = aiRouting();
  if (!b.agent) return json(res,400,{ error:'agent required' });
  if (b.mode === 'auto') delete r[b.agent];
  else r[b.agent] = { mode: b.mode || 'fixed', providerId: b.providerId || null, fallbackIds: (b.fallbackIds || []).filter(Boolean) };
  save();
  json(res,200, { agent: b.agent, routing: r[b.agent] || { mode:'auto' } });
};
routes['GET /api/ai/usage'] = async (req,res) => json(res,200, aiUsageToday());

/* ---- Local Hugging Face model hosting (llama.cpp / llama-server) ---- */
const LLAMA_HOME = process.env.LLAMA_HOME || path.join(ROOT, 'local-model');
const LLAMA_PORT = Number(process.env.LLAMA_PORT || 11540);
ctx.llamaChild = null;
function llamaPaths(){ return { bin: path.join(LLAMA_HOME, 'bin', 'llama-server'), models: path.join(LLAMA_HOME, 'models'), pidFile: path.join(LLAMA_HOME, 'server.pid') }; }
async function llamaRunning(){
  try { const r = await fetch(`http://127.0.0.1:${LLAMA_PORT}/health`, { signal: AbortSignal.timeout(1500) }); return r.ok; }
  catch { return false; }
}
routes['GET /api/ai/local/status'] = async (req,res) => {
  const { bin, models } = llamaPaths();
  const files = fs.existsSync(models) ? fs.readdirSync(models).filter(f => f.endsWith('.gguf')) : [];
  json(res,200,{ home: LLAMA_HOME, binaryPresent: fs.existsSync(bin), models: files,
    running: await llamaRunning(), port: LLAMA_PORT,
    hint: !fs.existsSync(bin) ? 'Download llama.cpp (ubuntu-x64 tarball) into $LLAMA_HOME/bin and a GGUF model into $LLAMA_HOME/models — see the Local model panel note.' : null });
};
routes['POST /api/ai/local/start'] = async (req,res) => {
  const b = await body(req);
  const { bin, models } = llamaPaths();
  if (!fs.existsSync(bin)) return json(res,400,{ error:'llama-server binary not found at ' + bin });
  const modelFile = b.model || fs.readdirSync(models).find(f => f.endsWith('.gguf'));
  if (!modelFile) return json(res,400,{ error:'No GGUF model in ' + models + ' — download one first' });
  if (await llamaRunning()) return json(res,200,{ ok:true, already:true });
  const threads = Math.max(1, Math.min(4, (require('os').cpus().length || 2) - 1));
  ctx.llamaChild = spawn(bin, ['-m', path.join(models, modelFile), '--port', String(LLAMA_PORT), '--host', '127.0.0.1', '-c', String(b.ctx || 2048), '-t', String(threads)], { detached:false });
  ctx.llamaChild.stdout.on('data', () => {}); ctx.llamaChild.stderr.on('data', () => {});
  ctx.llamaChild.on('exit', () => { ctx.llamaChild = null; });
  let up = false;
  for (let i = 0; i < 20; i++){ await new Promise(r => setTimeout(r, 1000)); if (await llamaRunning()){ up = true; break; } }
  logActivity(`Local model ${up ? 'started' : 'failed to start'}: ${modelFile} (port ${LLAMA_PORT}, ${threads} threads)`);
  json(res, up ? 200 : 500, up ? { ok:true, model: modelFile, port: LLAMA_PORT } : { error:'llama-server did not become healthy in 20s — check RAM/threads for this box' });
};
routes['POST /api/ai/local/stop'] = async (req,res) => {
  if (ctx.llamaChild){ try { ctx.llamaChild.kill('SIGTERM'); } catch {} ctx.llamaChild = null; }
  json(res,200,{ ok:true, running: false });
};
routes['POST /api/ai/local/download'] = async (req,res) => {
  const b = await body(req);   // {url} direct GGUF URL (Hugging Face resolve link)
  if (!b.url || !/^https:\/\/.+\.gguf(\?|$)/i.test(b.url)) return json(res,400,{ error:'Provide a direct .gguf HTTPS URL (Hugging Face → Files → resolve link)' });
  const dest = path.join(llamaPaths().models, path.basename(b.url.split('?')[0]));
  fs.mkdirSync(llamaPaths().models, { recursive: true });
  spawn('curl', ['-sL','-o', dest, b.url], { detached:true, stdio:'ignore' }).unref();
  logActivity('Local model download started: ' + path.basename(dest));
  json(res,202,{ ok:true, file: path.basename(dest), note:'Downloading in background — check status for the file to appear, then Start.' });
};
routes['POST /api/ai/assist'] = async (req,res) => {   // generic: admin "try it" + agent hooks
  const b = await body(req);
  if (!b.user) return json(res,400,{ error:'user prompt required' });
  const out = await aiAssist(b.agent || '__manual__', { system: b.system || '', user: b.user, maxTokens: b.maxTokens || 512 });
  json(res,200, out);
};
routes['GET /api/ai/setup'] = async (req,res) => json(res,200, { configured: !!(ctx.db.settings.setup && ctx.db.settings.setup.aiConfigured), opencodeKeyMasked: maskKey(ctx.db.settings.setup && ctx.db.settings.setup.opencodeKey), promptedAt: (ctx.db.settings.setup || {}).aiPromptedAt || null });
routes['POST /api/ai/setup'] = async (req,res) => {   // first-run: save initial key(s), generate the OpenCode key once
  const b = await body(req);
  ctx.db.settings.setup = ctx.db.settings.setup || {};
  const added = [];
  for (const s of (b.providers || [])){
    const preset = AI_PRESETS.find(x => x.id === s.preset);
    if (!preset) continue;
    if (aiProviders().some(x => x.id === preset.id)) continue;
    aiProviders().push({ id: preset.id, name: preset.name, type: preset.type, baseUrl: s.baseUrl || preset.baseUrl, apiKey: s.apiKey || '', models: preset.models.slice(), enabled: true, free: !!preset.free, isDefault: !aiProviders().some(x => x.isDefault), note: preset.note, createdAt: new Date().toISOString() });
    added.push(preset.id);
  }
  if (b.promptedAt) ctx.db.settings.setup.aiPromptedAt = b.promptedAt;
  let opencodeKey = null;
  if (!ctx.db.settings.setup.opencodeKey){ ctx.db.settings.setup.opencodeKey = 'oc_' + crypto.randomBytes(24).toString('hex'); opencodeKey = ctx.db.settings.setup.opencodeKey; }
  ctx.db.settings.setup.aiConfigured = true;
  save();
  logActivity(`AI setup completed — ${added.length} provider(s) added (${added.join(', ') || 'none'}), OpenCode key ${opencodeKey ? 'generated' : 'already present'}`);
  json(res,200, { ok:true, added, opencodeKey, opencodeKeyMasked: maskKey(ctx.db.settings.setup.opencodeKey) });
};

/* ================= CREW LOCATION TRACKING (consent-gated, work-hours only) ================= */
function haversineM(aLat, aLng, bLat, bLng){
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const h = Math.sin(dLat/2)**2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng/2)**2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function crewByToken(token){
  const u = ctx.db.users.find(u => u.portalToken === token);
  if (u) return { id: u.employeeId || ('e-' + u.id), name: u.name, userId: u.id };
  const p = ctx.db.portals.find(p => p.token === token);
  if (p) { const e = ctx.db.employees.find(e => e.name === p.name); return e ? { id: e.id, name: e.name } : { id: null, name: p.name }; }
  return null;
}
function isClockedIn(employeeId){
  const today = new Date().toISOString().slice(0,10);
  return ctx.db.timeEntries.some(t => t.employeeId === employeeId && t.date === today && t.clockedIn && !t.clockedOut);
}
/* dwell: minutes inside the onsite radius of the assigned job, from today's pings */
function dwellToday(employeeId){
  const T = ctx.db.settings.tracking, today = new Date().toISOString().slice(0,10);
  const pings = ctx.db.locations.filter(l => l.employeeId === employeeId && (l.at||'').slice(0,10) === today).sort((a,b) => a.at.localeCompare(b.at));
  let onsiteMin = 0, totalMin = 0;
  for (let i = 1; i < pings.length; i++){
    const dt = Math.min(30, (new Date(pings[i].at) - new Date(pings[i-1].at)) / 60000);   // cap gaps at 30 min
    totalMin += dt;
    const job = ctx.db.jobs.find(j => j.id === pings[i].jobId) || ctx.db.jobs.find(j => j.status === 'in-progress');
    if (job && job.siteLat && haversineM(pings[i].lat, pings[i].lng, job.siteLat, job.siteLng) <= T.onsiteRadiusM) onsiteMin += dt;
  }
  return { pings: pings.length, totalMin: Math.round(totalMin), onsiteMin: Math.round(onsiteMin) };
}

/* ================= PAYROLL (hours approval → run → pay, with progress) ================= */
function payrollSummary(){
  const s = ctx.db.settings.payroll, since = new Date(Date.now() - s.payPeriodDays * 864e5).toISOString().slice(0,10);
  const entries = ctx.db.timeEntries.filter(t => t.date >= since && !t.paidOut);
  const byEmp = {};
  entries.forEach(t => { (byEmp[t.employeeId] = byEmp[t.employeeId] || []).push(t); });
  const rows = Object.entries(byEmp).map(([empId, list]) => {
    const emp = ctx.db.employees.find(e => e.id === empId);
    const hours = list.reduce((a, t) => a + t.hours, 0);
    const approvedH = list.filter(t => t.approved).reduce((a, t) => a + t.hours, 0);
    const rate = (emp && emp.rate) || s.defaultHourlyRate;
    const reg = Math.min(approvedH, s.overtimeThreshold), ot = Math.max(0, approvedH - s.overtimeThreshold);
    const dwell = dwellToday(empId);
    return { employeeId: empId, employee: emp ? emp.name : empId, rate, entries: list.length,
      hours: +hours.toFixed(1), approvedHours: +approvedH.toFixed(1), pendingHours: +(hours - approvedH).toFixed(1),
      regular: reg, overtime: ot, amount: Math.round((reg * rate + ot * rate * s.otMultiplier) * 100) / 100,
      onsiteTodayMin: dwell.onsiteMin, trackedTodayMin: dwell.totalMin,
      ready: !s.requireHoursApproval || approvedH >= hours };
  });
  // include the rest of the roster so the admin sees the whole team, even with no unpaid hours
  ctx.db.employees.filter(e => !byEmp[e.id]).forEach(e => {
    const dwell = dwellToday(e.id);
    rows.push({ employeeId: e.id, employee: e.name, rate: e.rate || s.defaultHourlyRate, entries: 0,
      hours: 0, approvedHours: 0, pendingHours: 0, regular: 0, overtime: 0, amount: 0,
      onsiteTodayMin: dwell.onsiteMin, trackedTodayMin: dwell.totalMin, ready: true });
  });
  return { periodStart: since, periodEnd: new Date().toISOString().slice(0,10), settings: s, rows,
    totalReady: rows.filter(r => r.ready).reduce((a, r) => a + r.amount, 0) };
}


/* ================= PROSPECT SCOUT + OUTREACH ROUTES ================= */
routes['GET /api/prospects'] = async (req,res) => json(res,200, ctx.db.prospects);
routes['POST /api/agent/prospect'] = async (req,res) => { const b = await body(req); const pendingBefore = ctx.db.approvals.filter(a => a.status === 'pending' && a.type === 'email').length;
      const out = prospectScout(b.count);
      const fresh = ctx.db.approvals.filter(a => a.status === 'pending' && a.type === 'email').slice(pendingBefore);
      for (const apv of fresh){
        const ld = ctx.db.leads.find(x => x.id === apv.leadId);
        const ai = await aiAssist('scout', { system:'You write short, specific B2B intro emails for Lines & Logos (Memphis TN — gym floors, court restriping, wall wraps, donor walls, signage, athletic surfacing). Tone: confident, local, no hype. Never invent results, certifications, or prices. One question max.',
          user:`Prospect: ${apv.title}
Company context: ${ld ? ld.company + ' — ' + (ld.service || '') + ' — ' + (ld.city || '') : 'unknown'}

Current template email:
${apv.detail}

Rewrite it personalized for this prospect.`, maxTokens: 320 });
        if (!ai.simulated && ai.text){ apv.detail = ai.text; apv.aiAssisted = ai.provider; }
      }
      if (fresh.some(a => a.aiAssisted)) logActivity(`Prospect Scout: ${fresh.filter(a => a.aiAssisted).length}/${fresh.length} intro email(s) AI-personalized`); save(); json(res,200,out); };
/* admin: edit / add to the territory pool */
routes['POST /api/prospects'] = async (req,res) => {
  const b = await body(req);
  if (!b.business || !b.email) return json(res,400,{ error:'Business name and email required' });
  const p = { id: uid('pr'), status: 'pool', type: b.type || 'school', poc: b.poc || '', phone: b.phone || '', website: b.website || '', city: b.city || '', ...b };
  ctx.db.prospects.push(p); save(); logActivity(`Prospect pool: added ${p.business} (${p.city})`); json(res,201,p);
};
/* approving an 'email' approval = send the intro email and advance the lead */
routes['POST /api/approvals/send-email'] = async (req,res) => {
  const b = await body(req); const id = b.id;
  const a = ctx.db.approvals.find(a => a.id === id); if (!a || a.type !== 'email') return json(res,404,{ error:'Email approval not found' });
  a.status = 'approved'; a.decidedAt = new Date().toISOString();
  const lead = ctx.db.leads.find(l => l.id === a.leadId); if (!lead) return json(res,404,{ error:'Lead not found' });
  sendEmail(lead.email, `Your facility's floors, courts & walls — lasting impressions`, a.detail || introEmailBody(lead), lead.id);
  lead.stage = 'contacted'; lead.contactedAt = new Date().toISOString();
  const pr = ctx.db.prospects.find(p => p.business === lead.company); if (pr) pr.status = 'emailed';
  logActivity(`Intro email sent to ${lead.company} (${lead.email}) — lead moved to contacted`);
  save(); json(res,200,{ ok:true, lead: lead.id, stage: lead.stage });
};

/* ================= PHOTO REQUESTS (client asks → approval → approved album emailed) ================= */
routes['POST /api/photo-requests'] = async (req,res) => {                 // public — client request
  const b = await body(req);
  if (!b.email) return json(res,400,{ error:'Email required' });
  const lead = ctx.db.leads.find(l => l.email === b.email) || null;
  const req0 = { id: uid('phr'), name: b.name || (lead && lead.name) || '', email: b.email,
    interest: b.interest || 'before/after photos', jobId: b.jobId || null, status: 'pending', createdAt: new Date().toISOString() };
  ctx.db.photoRequests.push(req0);
  ctx.db.approvals.push({ id: uid('apv'), type: 'photo-delivery', photoRequestId: req0.id,
    title: `Photo delivery — ${req0.name || req0.email}`, amount: null, requestedBy: 'Client request',
    status: 'pending', created: req0.createdAt.slice(0,10),
    detail: `${req0.name || 'A prospect'} (${req0.email}) asked for ${req0.interest}. Approving emails them the approved photo albums only.` });
  notify(ctx.db.settings.quotes.approvalEmail, `Photo request — ${req0.name || req0.email}`, `${req0.interest} · approve in Approvals and the approved albums are emailed automatically.`, ['in-app']);
  logActivity(`Photo request from ${req0.email} queued for approval`);
  save(); json(res,201,{ ok:true, status: 'pending-approval' });
};
routes['GET /api/photo-requests'] = async (req,res) => json(res,200, ctx.db.photoRequests.slice().reverse());

/* ================= PHOTO & REFERENCE OPT-OUT (public e-sign) ================= */
routes['POST /api/optout'] = async (req,res) => {                          // public
  const b = await body(req);
  if (!b.business || !b.email || !b.signature) return json(res,400,{ error:'Business, email and signature required' });
  const o = { id: uid('oo'), business: b.business, name: b.name || '', email: b.email,
    scope: b.scope || 'photos-and-reference', signature: b.signature, signedAt: new Date().toISOString(), ip: req.socket.remoteAddress || '' };
  ctx.db.optOuts.push(o);
  const acct = ctx.db.accounts.find(a => a.name.toLowerCase() === (b.business||'').toLowerCase());
  if (acct) { acct.photoConsent = false; acct.referenceConsent = false; }
  ctx.db.gallery.filter(g => acct && ctx.db.jobs.find(j => j.id === g.jobId && j.accountId === acct.id)).forEach(g => { g.status = 'rejected'; g.optOut = true; });
  notify(ctx.db.settings.quotes.approvalEmail, `Opt-out signed — ${o.business}`, `${o.name} (${o.email}) opted out of photo sharing / reference use. Signed ${o.signedAt}.`, ['in-app','email']);
  logActivity(`Photo & reference opt-out signed: ${o.business} (${o.signature})`);
  save(); json(res,201,{ ok:true, id: o.id, signedAt: o.signedAt });
};
routes['GET /api/optouts'] = async (req,res) => json(res,200, ctx.db.optOuts.slice().reverse());

/* ================= CREW LOCATION TRACKING ROUTES ================= */
routes['POST /api/portal/location-consent'] = async (req,res,token) => {
  const who = crewByToken(token); if (!who) return json(res,404,{ error:'Portal not found' });
  const b = await body(req);
  if (b.granted === false || !b.signature) return json(res,400,{ error:'Signature required to consent' });
  ctx.db.locationConsents = ctx.db.locationConsents || [];
  const c = { id: uid('lc'), employeeId: who.id, name: who.name, granted: true, signature: b.signature, at: new Date().toISOString() };
  ctx.db.locationConsents = ctx.db.locationConsents.filter(x => x.employeeId !== who.id); ctx.db.locationConsents.push(c);
  const emp = ctx.db.employees.find(e => e.id === who.id); if (emp) emp.locationConsentAt = c.at;
  logActivity(`Location tracking consent signed: ${who.name}`); save(); json(res,200,{ ok:true, consentAt: c.at });
};
routes['POST /api/portal/location'] = async (req,res,token) => {
  const who = crewByToken(token); if (!who) return json(res,404,{ error:'Portal not found' });
  const T = ctx.db.settings.tracking;
  if (!T.enabled) return json(res,403,{ error:'Location tracking is disabled in settings' });
  const consented = (ctx.db.locationConsents || []).some(c => c.employeeId === who.id && c.granted);
  if (T.requireConsent && !consented) return json(res,403,{ error:'Consent required — sign the location consent in your crew portal first' });
  if (T.workHoursOnly !== false && who.id && !isClockedIn(who.id)) return json(res,403,{ error:'Not clocked in — location is only recorded during clocked-in work hours' });
  const b = await body(req);
  if (typeof b.lat !== 'number' || typeof b.lng !== 'number') return json(res,400,{ error:'lat/lng required' });
  const today = new Date().toISOString().slice(0,10);
  const entry = ctx.db.timeEntries.find(t => t.employeeId === who.id && t.date === today && t.clockedIn && !t.clockedOut);
  const ping = { id: uid('loc'), employeeId: who.id, name: who.name, at: new Date().toISOString(),
    lat: b.lat, lng: b.lng, accuracy: b.accuracy || null, jobId: (entry && entry.jobId) || b.jobId || null };
  ctx.db.locations.push(ping);
  if (ctx.db.locations.length > 5000) ctx.db.locations = ctx.db.locations.slice(-5000);
  save(); json(res,201,{ ok:true, at: ping.at, jobId: ping.jobId });
};
routes['GET /api/locations'] = async (req,res) => {                        // admin — live crew map data
  const today = new Date().toISOString().slice(0,10);
  const latest = {};
  ctx.db.locations.forEach(l => { latest[l.employeeId] = l; });
  json(res,200, ctx.db.employees.map(e => ({
    employeeId: e.id, name: e.name, role: e.role,
    consent: (ctx.db.locationConsents || []).some(c => c.employeeId === e.id && c.granted),
    clockedIn: isClockedIn(e.id),
    last: latest[e.id] || null,
    today: dwellToday(e.id),
    assignedJob: (ctx.db.jobs.find(j => j.crew && j.status === 'in-progress') || {}).title || null,
  })));
};
routes['GET /api/locations/trail'] = async (req,res) => {                  // admin — today's trail for one tech
  const q = (req.url.split('?')[1] || '').match(/employee=([^&]*)/);
  const id = q && decodeURIComponent(q[1]);
  const today = new Date().toISOString().slice(0,10);
  json(res,200, ctx.db.locations.filter(l => l.employeeId === id && (l.at||'').slice(0,10) === today));
};

/* ================= PAYROLL ROUTES ================= */
routes['GET /api/payroll'] = async (req,res) => json(res,200, { summary: payrollSummary(), runs: ctx.db.payrollRuns.slice().reverse(),
  payouts: ctx.db.payouts.slice().reverse() });
routes['POST /api/payroll/approve-hours'] = async (req,res) => {
  const b = await body(req);
  const since = new Date(Date.now() - ctx.db.settings.payroll.payPeriodDays * 864e5).toISOString().slice(0,10);
  let n = 0;
  ctx.db.timeEntries.filter(t => t.date >= since && !t.paidOut && (!b.employeeId || t.employeeId === b.employeeId))
    .forEach(t => { t.approved = true; t.approvedAt = new Date().toISOString(); n++; });
  logActivity(`Payroll: ${n} time entr${n === 1 ? 'y' : 'ies'} approved${b.employeeId ? ' for ' + empName(b.employeeId) : ''}`);
  save(); json(res,200,{ ok:true, approved: n });
};
routes['GET /api/payroll/history'] = async (req,res) => json(res,200, ctx.db.payrollRuns.slice().reverse());


routes['POST /api/portal/clock'] = async (req,res,token) => {
  const who = crewByToken(token); if (!who || !who.id) return json(res,404,{ error:'Portal not found' });
  const b = await body(req);
  const today = new Date().toISOString().slice(0,10);
  if (b.action === 'in') {
    if (isClockedIn(who.id)) return json(res,409,{ error:'Already clocked in' });
    const job = ctx.db.jobs.find(j => j.id === b.jobId) || ctx.db.jobs.find(j => j.status === 'in-progress');
    const t = { id: uid('t'), jobId: (job && job.id) || null, employeeId: who.id, date: today, hours: 0,
      note: 'Clocked in', clockedIn: new Date().toISOString(), clockedOut: null, approved: false };
    ctx.db.timeEntries.push(t);
    notify(ctx.db.settings.quotes.approvalEmail, `${who.name} clocked in`, `${job ? 'Job: ' + job.title + ' · ' : ''}${t.clockedIn.slice(11,16)} CT · location tracking active per signed consent.`, ['in-app']);
    logActivity(`${who.name} clocked in${job ? ' — ' + job.title : ''}`);
    save(); json(res,201,{ ok:true, entry: t.id, clockedIn: t.clockedIn, job: job && job.title });
  } else {
    const t = ctx.db.timeEntries.find(t => t.employeeId === who.id && t.date === today && t.clockedIn && !t.clockedOut);
    if (!t) return json(res,404,{ error:'No open shift to clock out of' });
    t.clockedOut = new Date().toISOString();
    t.hours = Math.round(((new Date(t.clockedOut) - new Date(t.clockedIn)) / 3600e3) * 100) / 100;
    const dwell = dwellToday(who.id);
    t.onsiteMin = dwell.onsiteMin; t.trackedMin = dwell.totalMin;
    notify(ctx.db.settings.quotes.approvalEmail, `${who.name} clocked out — ${t.hours}h`, `On-site ${Math.round(dwell.onsiteMin/60*10)/10}h of ${Math.round(dwell.totalMin/60*10)/10}h tracked. Location recording stopped.`, ['in-app']);
    logActivity(`${who.name} clocked out — ${t.hours}h logged`);
    save(); json(res,200,{ ok:true, hours: t.hours, onsiteMin: dwell.onsiteMin });
  }
};
routes['GET /api/portal/shift'] = async (req,res,token) => {
  const who = crewByToken(token); if (!who) return json(res,404,{ error:'Portal not found' });
  const T = ctx.db.settings.tracking;
  json(res,200,{ employeeId: who.id, clockedIn: who.id ? isClockedIn(who.id) : false,
    consent: (ctx.db.locationConsents || []).some(c => c.employeeId === who.id && c.granted),
    trackingEnabled: T.enabled, intervalMin: T.intervalMin, retentionDays: T.retentionDays });
};

/* ================= AFFILIATE ROUTES ================= */
/* public — program terms shown on partners.html (commission % is owner-editable in settings) */
routes['GET /api/affiliate-program'] = async (req,res) => {
  const A = ctx.db.settings.affiliate;
  json(res,200,{ enabled: A.enabled, defaultPct: A.defaultPct, recommendedPct: A.recommendedPct, tiers: A.tiers,
    minPayout: A.minPayout, cookieDays: A.cookieDays, payoutDays: A.payoutDays, basis: A.basis, note: A.note });
};
/* public — promoter / creator / sales partner application; Hiring-style agent screens and onboards instantly */
routes['POST /api/affiliates/apply'] = async (req,res) => {
  const b = await body(req);
  if (!b.name || !b.email) return json(res,400,{ error:'Name and email required' });
  if (ctx.db.affiliates.some(a => a.email === b.email)) return json(res,409,{ error:'An affiliate account already exists for this email — check your inbox for the dashboard link.' });
  const type = ['promoter','creator','partner'].includes(b.type) ? b.type : 'promoter';
  const code = ((b.name.split(' ').pop() || 'PARTNER').replace(/[^a-z]/gi,'').slice(0,8).toUpperCase() || 'PARTNER') + (ctx.db.settings.affiliate.tiers[type] || ctx.db.settings.affiliate.defaultPct);
  const aff = { id: uid('af'), name: b.name, email: b.email, phone: b.phone || '', type,
    code, token: crypto.randomBytes(16).toString('hex'), pct: null, status: ctx.db.settings.affiliate.autoApprove ? 'active' : 'pending',
    payoutMethod: b.payoutMethod || '', audience: b.audience || '', createdAt: new Date().toISOString() };
  ctx.db.affiliates.push(aff);
  sendEmail(aff.email, 'Welcome to the Lines & Logos partner program',
    `Hi ${firstName(aff.name)} — you're in. Your referral code is ${aff.code} and your dashboard is live: /affiliate.html?token=${aff.token} — you earn ${affPct(aff)}% of the first job from every customer you refer.`);
  notify(ctx.db.settings.quotes.approvalEmail, `New affiliate: ${aff.name} (${aff.type})`, `${aff.email} joined via partners page — code ${aff.code}, ${affPct(aff)}% commission.`, ['in-app','email']);
  logActivity(`Affiliate program: ${aff.name} (${aff.type}) joined — code ${aff.code}`);
  save();
  json(res,201,{ ok:true, status: aff.status, code: aff.code, token: aff.token, pct: affPct(aff), dashboardUrl: `/affiliate.html?token=${aff.token}` });
};
/* admin — affiliate roster with ledger + funnel stats */
routes['GET /api/affiliates'] = async (req,res) => json(res,200, ctx.db.affiliates.map(a => ({
  ...a, pctEffective: affPct(a), ledger: affLedger(a.id),
  referrals: ctx.db.leads.filter(l => l.affiliateCode === a.code).length,
  accounts: ctx.db.accounts.filter(x => x.affiliateCode === a.code).length,
  jobs: ctx.db.jobs.filter(j => j.affiliateCode === a.code || (ctx.db.accounts.find(x => x.id === j.accountId) || {}).affiliateCode === a.code).length,
})));
routes['POST /api/affiliates/approve'] = async (req,res,id) => {
  const a = ctx.db.affiliates.find(x => x.id === id); if (!a) return json(res,404,{error:'Affiliate not found'});
  a.status = 'active';
  sendEmail(a.email, 'Your Lines & Logos partner account is approved', `Your referral code ${a.code} is live. Dashboard: /affiliate.html?token=${a.token}`);
  logActivity(`Affiliate approved: ${a.name}`); save(); json(res,200,a);
};
routes['POST /api/affiliates/suspend'] = async (req,res,id) => {
  const a = ctx.db.affiliates.find(x => x.id === id); if (!a) return json(res,404,{error:'Affiliate not found'});
  a.status = 'suspended'; logActivity(`Affiliate suspended: ${a.name}`); save(); json(res,200,a);
};
/* token-authenticated affiliate dashboard (the token is the credential — same model as the crew portal) */
function affiliateDashboard(aff){
  const acctIds = ctx.db.accounts.filter(a => a.affiliateCode === aff.code).map(a => a.id);
  const jobs = ctx.db.jobs.filter(j => j.affiliateCode === aff.code || acctIds.includes(j.accountId));
  return {
    affiliate: { name: aff.name, email: aff.email, type: aff.type, code: aff.code, pct: affPct(aff), status: aff.status, payoutMethod: aff.payoutMethod, createdAt: aff.createdAt },
    program: { minPayout: ctx.db.settings.affiliate.minPayout, cookieDays: ctx.db.settings.affiliate.cookieDays, payoutDays: ctx.db.settings.affiliate.payoutDays,
      defaultPct: ctx.db.settings.affiliate.defaultPct, recommendedPct: ctx.db.settings.affiliate.recommendedPct, tiers: ctx.db.settings.affiliate.tiers, basis: ctx.db.settings.affiliate.basis },
    referralLink: '/?ref=' + aff.code,
    ledger: affLedger(aff.id),
    referrals: ctx.db.leads.filter(l => l.affiliateCode === aff.code)
      .map(l => ({ id: l.id, name: l.name, company: l.company, service: l.service, stage: l.stage, tier: l.tier, score: l.score, createdAt: l.createdAt })),
    jobs: jobs.map(j => ({ id: j.id, title: j.title, status: j.status, value: j.value, due: j.due })),
    commissions: ctx.db.commissions.filter(c => c.affiliateId === aff.id).slice().reverse(),
    notifications: ctx.db.notifications.filter(n => n.to === 'affiliate:' + aff.token).slice(-20).reverse(),
  };
}

/* ================= PROCUREMENT / HIRING ROUTES ================= */
routes['POST /api/agent/procure'] = async (req,res) => {
  const b = await body(req);
  let out;
  if (b.items && b.items.length) out = draftProcurement(b.items, { jobId: b.jobId || null, neededBy: b.neededBy || null });
  else if (b.jobId) { const job = ctx.db.jobs.find(j => j.id === b.jobId); if (!job) return json(res,404,{ error:'Job not found' });
    const need = materialsForJob(job); out = { job: job.title, ...need, ...draftProcurement(need.items, { jobId: job.id, neededBy: need.neededBy }) }; }
  else return json(res,400,{ error:'Pass jobId or items[]' });
  save(); json(res,200,out);
};
routes['GET /api/hiring'] = async (req,res) => json(res,200,{ packages: ctx.db.hirePackages, interviews: ctx.db.interviews, applicants: ctx.db.applicants });
collRoutes(routes, 'interviews', { prefix: 'iv',
  onCreate(iv){ if (!iv.status) iv.status = 'scheduled';
    addEvent(`Video interview — ${iv.name} (${iv.position || 'candidate'})`, 'interview', (iv.when || '').slice(0,10), { time: (iv.when || '').slice(11,16), link: iv.link });
    notify(ctx.db.settings.quotes.approvalEmail, `Interview added — ${iv.name}`, `${iv.position || ''} · ${iv.when} · ${iv.link || ''}`, ['in-app']); } });
collRoutes(routes, 'commissions', { prefix: 'cm' });
collRoutes(routes, 'filings', { prefix: 'fl', defaults: { status: 'upcoming' } });


};
