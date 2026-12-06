/* In-process request metrics (no external deps). Labels are bounded: method + status class only. */
const started = Date.now();
const counts = {};
let total = 0, inflight = 0, durMs = 0;
const buckets = [10, 50, 100, 250, 500, 1000, 5000];
const hist = new Array(buckets.length + 1).fill(0);

function start() { inflight++; }
function end(method, status, ms) {
  inflight--; total++; durMs += ms;
  const k = `${method} ${Math.floor(status / 100)}xx`;
  counts[k] = (counts[k] || 0) + 1;
  let i = buckets.findIndex(b => ms <= b); if (i < 0) i = buckets.length; hist[i]++;
}
function snapshot(extra = {}) {
  const mem = process.memoryUsage();
  return { uptimeSec: Math.round((Date.now() - started) / 1000), requests: { total, inflight, byMethodStatus: counts,
      avgMs: total ? Math.round(durMs / total * 10) / 10 : 0, latencyBucketsMs: Object.fromEntries([...buckets.map((b, i) => ['le' + b, hist[i]]), ['inf', hist[buckets.length]]]) },
    process: { rssMB: Math.round(mem.rss / 1048576), heapUsedMB: Math.round(mem.heapUsed / 1048576), node: process.version }, ...extra };
}
module.exports = { start, end, snapshot };
