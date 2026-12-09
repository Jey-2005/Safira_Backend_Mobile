// =============================================================================
// rane_mail_client.js
// Client for the Rane MasterApi Email API (SOP ISM_L01 "Email API").
//
// Auth flow:
//   1. GET  /getaccesskey  -> RSA public key (XML RSAKeyValue)
//   2. RSA PKCS#1 v1.5 encrypt "GenID:Password" (UTF-8), Base64 encode
//   3. POST /SendEmail with header  Authorization: Bearer <token>
//      (The SOP omits "Bearer " - verified 07-Oct-2026 that it is required.)
//
// Required .env : RANE_MAIL_GENID, RANE_MAIL_PASSWORD, RANE_MAIL_APP_NAME
// Optional .env : RANE_MAIL_ALLOWED_DOMAINS (comma-separated, empty = no restriction)
//                 RANE_MAIL_KEY_URL, RANE_MAIL_SEND_URL, RANE_MAIL_TIMEOUT
// Uses only Node built-ins (crypto, fetch). Node 18+ required.
// =============================================================================

require('dotenv').config({ quiet: true });
const crypto = require('crypto');

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------
const KEY_URL = process.env.RANE_MAIL_KEY_URL || 'https://api.ranegroup.com/MasterApi/api/getaccesskey';
const SEND_URL = process.env.RANE_MAIL_SEND_URL || 'https://api.ranegroup.com/MasterApi/api/SendEmail';
const TIMEOUT = parseInt(process.env.RANE_MAIL_TIMEOUT || '20', 10);
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// The token is static for a given key + password, so it is cached in memory.
// It is a reusable credential: never log or print it.
let authPromise = null;

class RaneMailError extends Error {
    constructor(message, status = null) {
        super(message);
        this.name = 'RaneMailError';
        this.status = status;
    }
}

// -----------------------------------------------------------------------------
// Recipient / attachment checks
// -----------------------------------------------------------------------------
function allowedDomains() {
    return new Set((process.env.RANE_MAIL_ALLOWED_DOMAINS || '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean));
}

function checkRecipients(field, rawValue, required) {
    const value = (rawValue || '').trim();
    if (!value) {
        if (required) throw new RaneMailError(`${field} recipient is empty`);
        return '';
    }
    const found = value.match(EMAIL_RE) || [];
    if (!found.length) throw new RaneMailError(`${field}: no valid email address in '${value}'`);
    const allowed = allowedDomains();
    if (allowed.size) {
        const blocked = found.filter((e) => !allowed.has(e.split('@').pop().toLowerCase()));
        if (blocked.length) throw new RaneMailError(`${field}: recipient domain not allowed (${blocked.join(', ')})`);
    }
    return value;
}

function checkAttachments(attachments) {
    let total = 0;
    for (const a of attachments) {
        if (!a || typeof a !== 'object' || !a.FileName || !a.ContentBase64) throw new RaneMailError('Each attachment needs FileName and ContentBase64');
        if (a.FileName.includes('/') || a.FileName.includes('\\')) throw new RaneMailError('Attachment FileName must not contain path separators');
        if (!BASE64_RE.test(a.ContentBase64)) throw new RaneMailError('Attachment ContentBase64 is not valid base64');
        total += Buffer.from(a.ContentBase64, 'base64').length;
    }
    if (total >= MAX_ATTACHMENT_BYTES) throw new RaneMailError('Attachments must total less than 2MB');
    return attachments;
}

// -----------------------------------------------------------------------------
// Authorization header (RSA public key from getaccesskey)
// -----------------------------------------------------------------------------
const xmlText = (xml, tag) => (xml.match(new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`)) || [])[1] || '';
const toBase64Url = (b64) => {
    let buf = Buffer.from(b64, 'base64');
    while (buf.length > 1 && buf[0] === 0) buf = buf.subarray(1);
    return buf.toString('base64url');
};

async function buildAuthHeader() {
    const genid = process.env.RANE_MAIL_GENID;
    const password = process.env.RANE_MAIL_PASSWORD;
    if (!genid || !password) throw new RaneMailError('RANE_MAIL_GENID / RANE_MAIL_PASSWORD not set in .env');

    const res = await fetch(KEY_URL, { signal: AbortSignal.timeout(TIMEOUT * 1000) });
    if (res.status !== 200) throw new RaneMailError(`getaccesskey failed: HTTP ${res.status}`, res.status);
    const data = await res.json();
    const items = data.Item || [];
    const xmlKey = items.length ? items[0].PUBLICKEY : null;
    if (data.IsError || !xmlKey) throw new RaneMailError('getaccesskey returned no public key');

    const publicKey = crypto.createPublicKey({
        key: { kty: 'RSA', n: toBase64Url(xmlText(xmlKey, 'Modulus')), e: toBase64Url(xmlText(xmlKey, 'Exponent')) },
        format: 'jwk',
    });
    const encrypted = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(`${genid}:${password}`, 'utf8'));
    return `Bearer ${encrypted.toString('base64')}`;
}

function getAuthHeader(forceRefresh = false) {
    if (forceRefresh || authPromise === null) {
        authPromise = buildAuthHeader().catch((e) => {
            authPromise = null;
            throw e;
        });
    }
    return authPromise;
}

// -----------------------------------------------------------------------------
// Send one email. Resolves with the API success message, rejects with RaneMailError.
// -----------------------------------------------------------------------------
async function sendRaneEmail({ to, subject, html_body, cc = '', attachments = null, application_name = null }) {
    const appName = application_name || process.env.RANE_MAIL_APP_NAME;
    if (!appName) throw new RaneMailError('RANE_MAIL_APP_NAME not set in .env');
    if (!subject || !String(subject).trim()) throw new RaneMailError('Subject is empty');

    const payload = {
        msgsubject: String(subject).trim(),
        msgbody: html_body || '',
        toid: checkRecipients('To', to, true),
        ccid: checkRecipients('Cc', cc, false),
        ApplicationName: appName,
        attachments: checkAttachments(attachments || []),
    };

    for (const attempt of [1, 2]) {
        const auth = await getAuthHeader(attempt === 2);
        const res = await fetch(SEND_URL, {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(TIMEOUT * 1000),
        });
        const text = await res.text();
        let body;
        try {
            body = JSON.parse(text);
        } catch {
            body = { MESSAGE: text.slice(0, 300) };
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) body = { MESSAGE: JSON.stringify(body).slice(0, 300) };

        if (res.status === 200 && body.MESSAGETYPE === 'SUCCESS') return body.MESSAGE ?? '';
        if (res.status === 401 && attempt === 1) continue;
        throw new RaneMailError(`SendEmail failed: HTTP ${res.status} - ${body.MESSAGE ?? 'unknown error'}`, res.status);
    }
}

module.exports = { sendRaneEmail, RaneMailError };
