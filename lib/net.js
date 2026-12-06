/* Outbound HTTP helper: timeout + bounded retry with exponential backoff.
 * Retries network errors, 429 and 5xx. Non-idempotent requests (POST without an
 * idempotency key) are never retried after the request may have been processed. */
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class HttpError extends Error {
  constructor(message, status, body) { super(message); this.name = 'HttpError'; this.status = status; this.body = body; }
}

async function request(url, opts = {}) {
  const { method = 'GET', headers = {}, body, retries = 2, timeoutMs = 15000, idempotent } = opts;
  const baseMs = Number(process.env.LL_HTTP_RETRY_MS || 300);
  const safe = idempotent !== undefined ? idempotent : (method === 'GET' || method === 'HEAD' || method === 'DELETE');
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
      const text = await r.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
      if (r.ok) return { status: r.status, json, text };
      lastErr = new HttpError(`HTTP ${r.status}`, r.status, json || text);
      if (!(safe && (r.status === 429 || r.status >= 500))) throw lastErr;
      const ra = Number(r.headers.get('retry-after'));
      if (attempt < retries) await sleep(ra > 0 ? Math.min(ra * 1000, 5000) : baseMs * 2 ** attempt);
    } catch (e) {
      if (e instanceof HttpError) { if (!(safe && (e.status === 429 || e.status >= 500)) || attempt >= retries) throw e; continue; }
      lastErr = new HttpError('Network error: ' + (e.message || e), 0, null);
      if (!safe || attempt >= retries) throw lastErr;
      await sleep(baseMs * 2 ** attempt);
    }
  }
  throw lastErr;
}

module.exports = { request, HttpError };
