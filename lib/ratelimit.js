/* Fixed-window rate limiter with bounded memory: expired buckets are swept
 * periodically and the map is capped so spoofed IPs cannot exhaust memory. */
function createLimiter({ windowMs, max, maxKeys = 10000 }) {
  const buckets = new Map();
  let lastSweep = Date.now();
  function sweep(now) {
    lastSweep = now;
    for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
    while (buckets.size > maxKeys) buckets.delete(buckets.keys().next().value);
  }
  return {
    hit(key, now = Date.now()) {
      if (now - lastSweep > windowMs || buckets.size > maxKeys) sweep(now);
      let b = buckets.get(key);
      if (!b || now > b.reset) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
      b.n++;
      return { allowed: b.n <= max, remaining: Math.max(0, max - b.n), retryAfter: Math.ceil((b.reset - now) / 1000) };
    },
    size: () => buckets.size,
  };
}

/* X-Forwarded-For is only honoured when LL_TRUST_PROXY=1 (deployed behind a proxy that sets it). */
function clientIp(req) {
  if (process.env.LL_TRUST_PROXY === '1') {
    const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xf) return xf;
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

module.exports = { createLimiter, clientIp };
