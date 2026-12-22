'use strict';

const telemetry = require('./telemetry');

function ts() {
  return new Date().toISOString();
}

function log(level, msg, meta) {
  const line = meta
    ? `[${ts()}] ${level} ${msg} ${JSON.stringify(meta)}`
    : `[${ts()}] ${level} ${msg}`;
  if (level === 'ERROR') console.error(line);
  else console.log(line);
  // Also an OTel log record tied to the active trace (no-op without an
  // OTLP endpoint; see telemetry.js).
  telemetry.emitLog(level.trim(), msg, meta);
}

module.exports = {
  info: (msg, meta) => log('INFO ', msg, meta),
  warn: (msg, meta) => log('WARN ', msg, meta),
  error: (msg, meta) => log('ERROR', msg, meta),
  debug: (msg, meta) => {
    if (process.env.DEBUG) log('DEBUG', msg, meta);
  },
};
