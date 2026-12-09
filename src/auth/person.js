// =============================================================================
// person.js - one signed-in PERSON = every active jsa_user row with their GenID.
//
// The web portal allows one row per role (same GenID). Approval steps are stored
// against whichever row was picked in the route, so every check here looks at
// ALL of the person's active rows. Inactive rows never grant anything.
// =============================================================================

const db = require('../db');
const { NOTIFY_ONLY_ROLES, ROLE_PRIORITY, ROLE_LABELS, capabilitiesFor } = require('../lib/roles');

const rank = (role) => (ROLE_PRIORITY.includes(role) ? ROLE_PRIORITY.indexOf(role) : ROLE_PRIORITY.length);

/** All rows (active or not) for a GenID, with company and plant names. */
async function rowsForGenid(genid) {
    return db.many(`
        SELECT u.id, u.genid, u.name, u.email_id, u.department, u.role, u.company_id, u.plant_id, u.is_active,
               c.company_name, p.plant_name
        FROM jsa_user u
        LEFT JOIN jsa_company c ON c.id = u.company_id
        LEFT JOIN jsa_plant p ON p.id = u.plant_id
        WHERE lower(u.genid) = lower($1)
        ORDER BY u.id
    `, [genid]);
}

/** Build the person object from rows. Returns null when no active portal row exists. */
function buildPerson(allRows) {
    const rows = allRows
        .filter((r) => r.is_active && !NOTIFY_ONLY_ROLES.includes(r.role) && ROLE_PRIORITY.includes(r.role))
        .sort((a, b) => rank(a.role) - rank(b.role) || a.id - b.id);
    if (!rows.length) return null;

    const primary = rows[0];
    const roles = [...new Set(rows.map((r) => r.role))];
    const ids = rows.map((r) => r.id);
    const rowsWith = (...wanted) => rows.filter((r) => wanted.includes(r.role));
    const plantsFor = (...wanted) => [...new Set(rowsWith(...wanted).map((r) => r.plant_id).filter((v) => v != null))];

    return {
        genid: primary.genid,
        name: primary.name,
        primary,
        rows,
        ids,
        roles,
        has: (...wanted) => wanted.some((r) => roles.includes(r)),
        rowsWith,
        /** Highest-priority row holding one of the roles, or null. */
        rowFor: (...wanted) => rowsWith(...wanted)[0] || null,
        plantsFor,
        capabilities: capabilitiesFor(roles),
    };
}

/** What the app receives as "the user". Never includes other people's data. */
function publicProfile(person) {
    const p = person.primary;
    return {
        id: p.id,
        genid: p.genid,
        name: p.name,
        email: p.email_id,
        department: p.department,
        primaryRole: p.role,
        primaryRoleLabel: ROLE_LABELS[p.role] || p.role,
        roles: person.roles.map((r) => ({ role: r, label: ROLE_LABELS[r] || r })),
        company: p.company_name || null,
        plant: p.plant_name || null,
        assignments: person.rows.map((r) => ({ role: r.role, label: ROLE_LABELS[r.role] || r.role, plant: r.plant_name || null, company: r.company_name || null })),
        tabs: person.capabilities.tabs,
        approvalTypes: person.capabilities.approvalTypes,
    };
}

module.exports = { rowsForGenid, buildPerson, publicProfile };
