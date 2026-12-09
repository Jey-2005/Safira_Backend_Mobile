// =============================================================================
// middleware.js - JWT issue/verify and the authenticate / requireRole guards.
//
// The token carries only the GenID. On EVERY request the person's rows are read
// again, so a user deactivated (or whose role is removed) in the web portal
// loses access immediately, not when the token expires.
// The app never sends user ids for "who am I": every route takes identity from here.
// =============================================================================

const jwt = require('jsonwebtoken');
const config = require('../config');
const { HttpError } = require('../lib/http');
const { rowsForGenid, buildPerson } = require('./person');

const ALGORITHM = 'HS256';

function issueToken(person) {
    const token = jwt.sign({ sub: person.genid }, config.jwt.secret, {
        algorithm: ALGORITHM,
        expiresIn: config.jwt.expiresIn,
        issuer: config.jwt.issuer,
        audience: config.jwt.audience,
    });
    const { exp } = jwt.decode(token);
    return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

async function authenticate(req, res, next) {
    const header = req.get('authorization') || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return next(new HttpError(401, 'Sign in to continue.', 'NO_TOKEN'));

    let claims;
    try {
        claims = jwt.verify(token, config.jwt.secret, {
            algorithms: [ALGORITHM],
            issuer: config.jwt.issuer,
            audience: config.jwt.audience,
        });
    } catch (e) {
        const expired = e.name === 'TokenExpiredError';
        return next(new HttpError(401, expired ? 'Your session has expired. Sign in again.' : 'Sign in again.', expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID'));
    }

    try {
        const person = buildPerson(await rowsForGenid(String(claims.sub || '')));
        if (!person) return next(new HttpError(401, 'Your account is inactive or has no app access. Contact IT Team.', 'ACCOUNT_INACTIVE'));
        req.person = person;
        return next();
    } catch (e) {
        return next(e);
    }
}

/** Allow the request only when the person holds at least one of the roles. */
const requireRole = (...roles) => (req, res, next) => (
    req.person && req.person.has(...roles)
        ? next()
        : next(new HttpError(403, 'Your role does not allow this action.'))
);

module.exports = { issueToken, authenticate, requireRole };
