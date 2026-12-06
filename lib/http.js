'use strict';
/* HTTP helpers: CORS allowlist, HSTS, and cached/streamed static file serving. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.mov': 'video/quicktime', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};
const ROOT_FILE_EXT = new Set(['.html', '.png', '.jpg', '.ico', '.svg', '.webmanifest', '.txt', '.xml']);
const PUBLIC_DIRS = new Set(['assets', 'icons', 'data', '.well-known']);

/* LL_ALLOWED_ORIGINS: comma-separated list of extra origins allowed to call the API cross-origin.
   Same-origin requests need no CORS headers. Capacitor/Electron wrappers: add their origins here. */
const NATIVE_ORIGINS = ['capacitor://localhost', 'https://localhost', 'http://localhost'];   // Capacitor wrappers
function allowedOrigins() {
  const extra = String(process.env.LL_ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
  return [...NATIVE_ORIGINS, ...extra];
}
function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return false;
  res.setHeader('Vary', 'Origin');
  if (!allowedOrigins().includes(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
  return true;
}

function applyHsts(req, res) {
  const https = (req.socket && req.socket.encrypted) || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  if (https) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

function cacheControl(ext, rel) {
  if (ext === '.html' || rel === 'sw.js' || ext === '.webmanifest') return 'no-cache';
  if (rel.startsWith('assets/') || rel.startsWith('icons/')) return 'public, max-age=3600, must-revalidate';
  return 'public, max-age=300';
}

/* ctx: { root, galleryAllows(rel) -> bool, notFound(res), forbidden(res) } */
function serveStatic(req, res, p, ctx) {
  const segs = p.split('/').filter(Boolean);
  if (p.includes('..') || segs.some((s, i) => s.startsWith('.') && !(i === 0 && s === '.well-known'))) return ctx.forbidden(res);
  if (segs.length > 1 && !PUBLIC_DIRS.has(segs[0])) return ctx.notFound(res);
  if (segs.length === 1 && !(ROOT_FILE_EXT.has(path.extname(segs[0]).toLowerCase()) || segs[0] === 'sw.js')) return ctx.notFound(res);
  if (segs[0] === 'data') {
    // only approved gallery uploads are public; everything else is behind authenticated API routes
    if (!(segs.length === 3 && segs[1] === 'uploads' && ctx.galleryAllows('data/uploads/' + segs[2]))) return ctx.notFound(res);
  }
  const rel = p === '/' ? 'index.html' : segs.join('/');
  const fp = path.join(ctx.root, rel);
  if (!fp.startsWith(ctx.root + path.sep)) return ctx.forbidden(res);
  fs.stat(fp, (err, st) => {
    if (err || !st.isFile()) return ctx.notFound(res);
    const ext = path.extname(fp).toLowerCase();
    const etag = 'W/"' + crypto.createHash('sha1').update(st.size + ':' + st.mtimeMs).digest('hex').slice(0, 16) + '"';
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cacheControl(ext, rel),
      'ETag': etag, 'Last-Modified': st.mtime.toUTCString(), 'Accept-Ranges': 'bytes',
    };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    let start = 0, end = st.size - 1, status = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), end); }
      else { start = Math.max(0, st.size - Number(m[2])); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); return res.end(); }
      status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(fp, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

module.exports = { MIME, applyCors, applyHsts, serveStatic };
