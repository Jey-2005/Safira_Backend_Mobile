// =============================================================================
// server.js - start the mobile API:  npm start
// =============================================================================

const config = require('./config');
const app = require('./app');
const db = require('./db');

const server = app.listen(config.port, config.host, () => {
    console.log(`[server] JSA mobile API listening on http://${config.host}:${config.port} (${config.nodeEnv}, TZ=${process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone})`);
    console.log(`[server] photos folder: ${config.uploadDir}`);
});

// Graceful stop (IIS/NSSM/systemd send SIGTERM / SIGINT)
const shutdown = (signal) => {
    console.log(`[server] ${signal} received, closing`);
    server.close(() => db.pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => console.error('[server] unhandled rejection:', e));
