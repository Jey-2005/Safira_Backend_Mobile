// =============================================================================
// app.js - Express application (no listen here, so tests can load it)
// =============================================================================

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const config = require('./config');
const db = require('./db');
const { HttpError, ok } = require('./lib/http');
const { authenticate } = require('./auth/middleware');

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', config.trustProxy);

app.use(helmet());
// The mobile app sends no Origin header; browsers are allowed only from CORS_ORIGINS
app.use(cors({ origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)), credentials: false }));
app.use(express.json({ limit: '100kb' }));

const json429 = (message) => (req, res) => res.status(429).json({ success: false, message, error: 'TOO_MANY_REQUESTS' });
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false, handler: json429('Too many sign-in attempts from this device. Wait a few minutes.') });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 240, standardHeaders: 'draft-8', legacyHeaders: false, handler: json429('Too many requests. Slow down and try again.') });

// ----------------------------------------------------------------------------- health
app.get('/health', async (req, res) => {
    try {
        await db.query('SELECT 1');
        return ok(res, { db: 'up' }, 'JSA mobile API is running');
    } catch {
        return res.status(503).json({ success: false, message: 'Database unreachable', error: 'DB_DOWN' });
    }
});

// ----------------------------------------------------------------------------- API v1
const v1 = express.Router();
v1.use(apiLimiter);
v1.use('/auth/login', loginLimiter);
v1.use('/auth', require('./routes/auth.routes'));
// Everything below needs a valid token
v1.use(authenticate);
v1.use('/jsas', require('./routes/jsa.routes'));
v1.use('/permits', require('./routes/ptw.routes'));
v1.use('/approvals', require('./routes/approval.routes'));
v1.use('/dashboard', require('./routes/dashboard.routes'));
v1.use('/files', require('./routes/files.routes'));
app.use('/api/v1', v1);

// ----------------------------------------------------------------------------- 404 + errors
app.use((req, res) => res.status(404).json({ success: false, message: 'Not found', error: 'NOT_FOUND' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof HttpError) {
        return res.status(err.status).json({ success: false, message: err.message, error: err.error, ...(err.details ? { fields: err.details } : {}) });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ success: false, message: 'Request body is not valid JSON.', error: 'BAD_JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ success: false, message: 'Request body is too large.', error: 'PAYLOAD_TOO_LARGE' });
    // Database / unexpected errors: full detail in the server log only, never to the client
    console.error(`[error] ${req.method} ${req.originalUrl} by=${req.person?.genid || '-'}:`, err);
    return res.status(500).json({ success: false, message: 'Something went wrong on the server. Try again; if it repeats, contact IT Team.', error: 'INTERNAL_ERROR' });
});

module.exports = app;
