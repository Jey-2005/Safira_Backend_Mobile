// =============================================================================
// config.js
// Reads and checks every environment variable once, at start-up.
// The process refuses to start when a required value is missing or unsafe.
// =============================================================================

require('dotenv').config({ quiet: true });
const path = require('path');

const errors = [];
const env = (key, fallback) => {
    const v = process.env[key];
    return v === undefined || v === '' ? fallback : v.trim();
};
const required = (key) => {
    const v = env(key);
    if (!v) errors.push(`${key} is required`);
    return v;
};
const int = (key, fallback) => {
    const raw = env(key);
    if (raw === undefined) return fallback;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n)) errors.push(`${key} must be a number`);
    return n;
};

const NODE_ENV = env('NODE_ENV', 'development');

const config = {
    nodeEnv: NODE_ENV,
    isProduction: NODE_ENV === 'production',
    host: env('HOST', '0.0.0.0'),
    port: int('PORT', 8090),
    // Number of reverse proxies in front of the API (IIS / nginx = 1). Needed for correct client IPs in rate limits and logs.
    trustProxy: int('TRUST_PROXY', 0),
    // Browser origins allowed to call the API. The mobile app is not a browser and needs no entry.
    corsOrigins: env('CORS_ORIGINS', '').split(',').map((s) => s.trim()).filter(Boolean),

    db: {
        host: required('DB_SERVER'),
        database: required('DB_NAME'),
        user: required('DB_USERNAME'),
        password: required('DB_PASSWORD'),
        port: int('DB_PORT', 5432),
        schema: env('DB_SCHEMA', 'public'),
        poolMax: int('DB_POOL_MAX', 10),
        ssl: env('DB_SSL', 'false') === 'true',
    },

    jwt: {
        secret: required('JWT_SECRET'),
        expiresIn: env('JWT_EXPIRES_IN', '12h'),
        issuer: 'rane-jsa-mobile-api',
        audience: 'rane-jsa-mobile-app',
    },

    ldap: {
        url: env('LDAP_URL', env('LADP_URL', '')),
        baseDn: env('BASE_DN', ''),
        bindFormat: env('LDAP_BIND_FORMAT', '{genid}@{domain}'),
        caCertPath: env('LDAP_CA_CERT_PATH', ''),
        timeoutMs: int('LDAP_TIMEOUT_MS', 8000),
        connectTimeoutMs: int('LDAP_CONNECT_TIMEOUT_MS', 5000),
    },

    login: {
        // The web portal keeps its own counter (5). Keep this lower so web + mobile together stay under the AD lockout threshold.
        maxFailures: int('LOGIN_MAX_FAILURES', 3),
        windowSeconds: int('LOGIN_WINDOW_SECONDS', 15 * 60),
        pauseSeconds: int('LOGIN_PAUSE_SECONDS', 15 * 60),
    },

    // MUST point at the same folder the web backend serves as /uploads, so photos taken on mobile show on the web and vice versa.
    uploadDir: path.resolve(env('UPLOAD_DIR', './uploads')),
    maxUploadBytes: int('MAX_UPLOAD_MB', 8) * 1024 * 1024,

    mail: {
        enabled: env('MAIL_ENABLED', 'true') === 'true',
    },
};

if (config.jwt.secret && config.jwt.secret.length < 32) errors.push('JWT_SECRET must be at least 32 characters (use a random value)');
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.db.schema)) errors.push('DB_SCHEMA must be a plain identifier');
if (config.isProduction && config.ldap.url.startsWith('ldap://')) {
    console.warn('[config] LDAP_URL uses ldap:// in production: passwords cross the network unencrypted. Use ldaps:// (port 636).');
}

if (errors.length) {
    console.error(`[config] Invalid configuration:\n  - ${errors.join('\n  - ')}`);
    process.exit(1);
}

module.exports = config;
