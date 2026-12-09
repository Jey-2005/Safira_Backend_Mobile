// =============================================================================
// auth.routes.js  ->  /api/v1/auth
//   POST /login   GenID + Windows password -> token + profile
//   GET  /me      current profile (the app calls it on start to validate the token)
//
// Order (same as web): input check -> portal database (exists, active, role)
//                      -> per-GenID pause -> Active Directory bind.
// =============================================================================

const express = require('express');
const { HttpError, ok } = require('../lib/http');
const { z, parse } = require('../lib/validate');
const { verifyAdPassword, AdUnavailableError } = require('../auth/ad');
const throttle = require('../auth/throttle');
const { rowsForGenid, buildPerson, publicProfile } = require('../auth/person');
const { issueToken, authenticate } = require('../auth/middleware');
const { NOTIFY_ONLY_ROLES } = require('../lib/roles');

const router = express.Router();

const MESSAGES = {
    noAccess: 'User does not have access! Contact IT Team.',
    inactive: 'User is inactive! Contact IT Team.',
    notifyOnly: 'This account only receives JSA and permit email notifications. There is no app access for it.',
    invalid_password: 'Incorrect password. Use your Rane network (Windows) password and try again.',
    account_locked: 'Your network account is locked. Contact IT Team.',
    account_disabled: 'Your network account is disabled. Contact IT Team.',
    account_expired: 'Your network account has expired. Contact IT Team.',
    password_expired: 'Your network password has expired. Change it on your Windows PC, then sign in again.',
    must_change_password: 'You must change your network password first. Change it on your Windows PC, then sign in again.',
    restricted: 'Your network account is not allowed to sign in at this time. Contact IT Team.',
    adUnavailable: 'The sign-in service is not reachable right now. Try again in a few minutes, or contact IT Team.',
    dbUnavailable: 'The JSA database is not reachable right now. Try again in a few minutes, or contact IT Team.',
};

const LoginBody = z.object({
    genid: z.string({ error: 'Enter your GenID.' }).trim().min(1, 'Enter your GenID.').max(64)
        .regex(/^[A-Za-z0-9._-]+$/, 'GenID can only contain letters, numbers, dots, hyphens and underscores.'),
    // Passed to AD exactly as typed: never trimmed, logged or stored
    password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(256, 'Password is too long.'),
});

// Audit line for every sign-in decision (never the password)
const authLog = (event, genid, req, extra = '') => console.log(`[auth] ${new Date().toISOString()} ${event} genid=${genid} ip=${req.ip} client=mobile${extra ? ` ${extra}` : ''}`);

router.post('/login', async (req, res) => {
    let body;
    try {
        body = parse(LoginBody, req.body);
    } catch (e) {
        // Single readable message for the login form
        throw new HttpError(422, e.message.replace(/^\w+: /, ''), 'VALIDATION_FAILED');
    }
    const { genid, password } = body;

    let rows;
    try {
        rows = await rowsForGenid(genid);
    } catch (e) {
        console.error(`[auth] database error: ${e.message}`);
        throw new HttpError(503, MESSAGES.dbUnavailable);
    }

    if (!rows.length) {
        authLog('denied:not_registered', genid, req);
        throw new HttpError(403, MESSAGES.noAccess, 'NO_ACCESS');
    }
    if (!rows.some((r) => r.is_active)) {
        authLog('denied:inactive', genid, req);
        throw new HttpError(403, MESSAGES.inactive, 'INACTIVE');
    }
    const person = buildPerson(rows);
    if (!person) {
        const notifyOnly = rows.some((r) => r.is_active && NOTIFY_ONLY_ROLES.includes(r.role));
        authLog(notifyOnly ? 'denied:notify_only_role' : 'denied:no_portal_role', genid, req);
        throw new HttpError(403, notifyOnly ? MESSAGES.notifyOnly : MESSAGES.noAccess, 'NO_ACCESS');
    }

    const key = String(person.genid).toLowerCase();
    const pause = throttle.pauseRemaining(key);
    if (pause > 0) {
        authLog('denied:paused', genid, req);
        const minutes = Math.ceil(pause / 60);
        throw new HttpError(429, `Too many incorrect passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or contact IT Team.`);
    }

    let result;
    try {
        result = await verifyAdPassword(person.genid, password);
    } catch (e) {
        if (e instanceof AdUnavailableError) {
            console.error(`[auth] Active Directory unavailable: ${e.message}`);
            throw new HttpError(503, MESSAGES.adUnavailable);
        }
        throw e;
    }

    if (!result.ok) {
        authLog(`denied:${result.reason}`, genid, req);
        if (result.reason !== 'invalid_password') throw new HttpError(403, MESSAGES[result.reason] || MESSAGES.invalid_password, 'AD_REFUSED');
        const left = throttle.recordFailure(key);
        if (left === 0) {
            throw new HttpError(429, `Too many incorrect passwords. Sign-in is paused for ${throttle.pauseSeconds / 60} minutes. Contact IT Team if you have forgotten your password.`);
        }
        const hint = left <= 2 ? ` ${left} attempt${left === 1 ? '' : 's'} left before sign-in is paused.` : '';
        throw new HttpError(401, `${MESSAGES.invalid_password}${hint}`, 'INVALID_CREDENTIALS');
    }

    throttle.clear(key);
    authLog('success', genid, req, `roles=${person.roles.join('+')}`);
    const { token, expiresAt } = issueToken(person);
    return ok(res, { token, expiresAt, user: publicProfile(person) }, 'Login successful');
});

router.get('/me', authenticate, (req, res) => ok(res, { user: publicProfile(req.person) }));

module.exports = router;
