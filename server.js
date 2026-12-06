/* Lines & Logos Business OS — entry point.
   The application is split into ordered modules under src/. They share one `ctx` object
   (config, db handle, helpers, route table) instead of module-level globals; each module
   registers its helpers/routes on `ctx` when loaded. Order matters: later modules may
   override routes defined by earlier ones (see "CANONICAL OVERRIDES" in src/router-server.js). */
'use strict';
const ctx = {};
const MODULES = require('./src/_order.json');
const target = process.env.LL_CTX_DEBUG ? new Proxy(ctx, { get(t, k) { if (!(k in t) && typeof k === 'string') console.error('[ctx-undefined]', k, new Error().stack.split('\n')[2].trim()); return t[k]; } }) : ctx;
for (const name of MODULES) require('./src/' + name)(target);
