'use strict';
/* Structured logger: JSON lines in production (LOG_FORMAT=json), readable text otherwise.
   LOG_LEVEL = debug | info | warn | error (default info). */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = () => LEVELS[process.env.LOG_LEVEL] || LEVELS.info;
const asJson = () => process.env.LOG_FORMAT === 'json' || (process.env.NODE_ENV === 'production' && process.env.LOG_FORMAT !== 'text');

function write(level, msg, fields) {
  if (LEVELS[level] < threshold()) return;
  const stream = LEVELS[level] >= LEVELS.warn ? process.stderr : process.stdout;
  if (asJson()) {
    stream.write(JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields }) + '\n');
  } else {
    const extra = fields && Object.keys(fields).length ? ' ' + JSON.stringify(fields) : '';
    stream.write(`${new Date().toISOString()} ${level.toUpperCase()} ${msg}${extra}\n`);
  }
}

module.exports = {
  debug: (m, f) => write('debug', m, f),
  info: (m, f) => write('info', m, f),
  warn: (m, f) => write('warn', m, f),
  error: (m, f) => write('error', m, f),
};
