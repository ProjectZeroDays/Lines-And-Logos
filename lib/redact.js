/* Strip secrets from settings before returning them to clients, and drop
 * secret-bearing keys from incoming settings writes (they are managed only
 * through dedicated integration routes / env vars). */
const SECRET_KEYS = new Set(['secret', 'webhookSecret', 'accessToken', 'refreshToken', 'clientSecret', 'smtpPass', 'opencodeKey', 'key', 'apiKey']);

function redact(v) {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEYS.has(k)) { if (x) o[k + 'Set'] = true; continue; }
      o[k] = redact(x);
    }
    return o;
  }
  return v;
}

function stripWritable(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return src;
  const o = {};
  for (const [k, x] of Object.entries(src)) {
    if (k === 'integrations' || k === 'aiProviders' || SECRET_KEYS.has(k) || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    o[k] = (x && typeof x === 'object') ? stripWritable(x) : x;
  }
  return o;
}

module.exports = { redact, stripWritable };
