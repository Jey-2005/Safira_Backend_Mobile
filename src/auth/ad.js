// =============================================================================
// ad.js - Active Directory password check (same behaviour as the web ad_auth.js)
//
// The database decides WHO may use the app (GenID, is_active, role).
// Active Directory decides whether the PASSWORD is right. The password is only
// passed to AD in one LDAP simple bind; it is never stored, logged or compared here.
// =============================================================================

const fs = require('fs');
const { Client } = require('ldapts');
const config = require('../config');

const { url: LDAP_URL, baseDn: BASE_DN, bindFormat: BIND_FORMAT } = config.ldap;

// dc=RANE,dc=com -> RANE.com
const AD_DOMAIN = BASE_DN.split(',').map((p) => p.trim()).filter((p) => /^dc=/i.test(p)).map((p) => p.slice(3)).join('.');

class AdUnavailableError extends Error {
    constructor(message, cause) {
        super(message);
        this.name = 'AdUnavailableError';
        this.cause = cause;
    }
}

function tlsOptions() {
    if (!LDAP_URL.startsWith('ldaps://')) return undefined;
    // Certificate validation stays ON. Without a CA file Node uses its default trust store.
    return config.ldap.caCertPath
        ? { ca: [fs.readFileSync(config.ldap.caCertPath)], rejectUnauthorized: true }
        : { rejectUnauthorized: true };
}

// AD adds a sub-code to LDAP result 49 (invalidCredentials): "... data 775, v4563"
const AD_SUBCODES = {
    '52e': 'invalid_password',
    '525': 'invalid_password', // user not found in AD: reported as a wrong password on purpose
    '530': 'restricted',
    '531': 'restricted',
    '532': 'password_expired',
    '533': 'account_disabled',
    '701': 'account_expired',
    '773': 'must_change_password',
    '775': 'account_locked',
};
const reasonFromBindError = (err) => {
    const m = /data\s+([0-9a-f]{3,4})/i.exec(err.message || '');
    return (m && AD_SUBCODES[m[1].toLowerCase()]) || 'invalid_password';
};

function bindNameFor(genid) {
    if (BIND_FORMAT.includes('{domain}') && !AD_DOMAIN) {
        throw new AdUnavailableError('BASE_DN is missing or has no dc= parts, so the AD domain is unknown.');
    }
    return BIND_FORMAT.replace('{genid}', genid).replace('{domain}', AD_DOMAIN);
}

/**
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 * @throws {AdUnavailableError} when AD cannot be reached or is not configured
 */
async function verifyAdPassword(genid, password) {
    if (!LDAP_URL) throw new AdUnavailableError('LDAP_URL is not configured.');
    // An empty password makes LDAP do an unauthenticated bind, which SUCCEEDS. Never allow it.
    if (typeof password !== 'string' || password.length === 0) return { ok: false, reason: 'invalid_password' };

    const bindName = bindNameFor(genid);
    let client;
    try {
        client = new Client({ url: LDAP_URL, timeout: config.ldap.timeoutMs, connectTimeout: config.ldap.connectTimeoutMs, tlsOptions: tlsOptions() });
    } catch (err) {
        throw new AdUnavailableError(`LDAP client could not be created: ${err.message}`, err);
    }
    try {
        await client.bind(bindName, password);
        return { ok: true };
    } catch (err) {
        if (err && err.code === 49) return { ok: false, reason: reasonFromBindError(err) };
        throw new AdUnavailableError(`AD bind failed: ${err.code || ''} ${err.message}`.trim(), err);
    } finally {
        try {
            await client.unbind();
        } catch (err) {
            console.warn(`[ad] LDAP unbind failed: ${err.message}`);
        }
    }
}

module.exports = { verifyAdPassword, AdUnavailableError };
