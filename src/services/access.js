// =============================================================================
// access.js - who may SEE a document and who may WORK on a permit.
// Every detail route calls these, so a user cannot open another plant's JSA or
// permit by changing the id in the URL (IDOR).
// =============================================================================

const { HttpError } = require('../lib/http');
const { ROLES, DISTINCT_LEVEL_ROLES } = require('../lib/roles');

/**
 * May the person view a document (jsa_document or ptw_document row)?
 * - System admin: everything
 * - Company admin: documents of their company
 * - Anyone (any role) assigned to the document's plant
 * - The initiator
 * - Anyone on the document's approval / extension route (onRoute)
 */
function canView(person, doc, onRoute = false) {
    if (!doc) return false;
    if (person.has(ROLES.ADMIN)) return true;
    if (person.rowsWith(ROLES.COMPANY_ADMIN).some((r) => r.company_id != null && r.company_id === doc.company_id)) return true;
    if (person.rows.some((r) => r.plant_id != null && r.plant_id === doc.plant_id)) return true;
    if (person.ids.includes(doc.initiator_id)) return true;
    return onRoute;
}

function assertCanView(person, doc, onRoute = false) {
    if (!doc) throw new HttpError(404, 'Not found.');
    // 404, not 403: do not confirm that a document of another plant exists
    if (!canView(person, doc, onRoute)) throw new HttpError(404, 'Not found.');
}

/**
 * The jsa_initiator row allowed to close / extend this permit, or null.
 * The owner always may; another initiator of the SAME plant may too (shift handover),
 * which is the web portal's rule.
 */
function workerRowFor(person, ptw) {
    const initiatorRows = person.rowsWith(ROLES.INITIATOR);
    return initiatorRows.find((r) => r.id === ptw.initiator_id)
        || initiatorRows.find((r) => r.plant_id != null && r.plant_id === ptw.plant_id)
        || null;
}

/**
 * Approver route rules (same as the web validateApproverRoute, plus role checks):
 * every approver active, of the permit's plant, holding the role of their slot,
 * and Level 1 / 2 / 3 held by different people (row id or GenID).
 * @param {Array<{id:number, role:string}>} slots  ordered route with the role each slot needs
 */
async function validateRoute(tx, slots, plantId) {
    const ids = slots.map((s) => s.id);
    if (new Set(ids).size !== ids.length) throw new HttpError(422, 'Each step of the route needs a different approver.');
    const rows = await tx.many('SELECT id, genid, role, plant_id, is_active FROM jsa_user WHERE id = ANY($1::int[])', [ids]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const seen = new Set();
    for (const slot of slots) {
        const u = byId.get(slot.id);
        if (!u || !u.is_active) throw new HttpError(422, 'One of the selected approvers no longer exists or is inactive. Reload and choose again.');
        if (u.plant_id !== plantId) throw new HttpError(422, "Every approver must belong to the permit's plant.");
        if (u.role !== slot.role) throw new HttpError(422, 'An approver was chosen for a level they do not hold. Reload and choose again.');
        if (!DISTINCT_LEVEL_ROLES.includes(u.role)) continue;
        const keys = [`id:${u.id}`, `genid:${String(u.genid || '').trim().toLowerCase()}`];
        if (keys.some((k) => seen.has(k))) throw new HttpError(422, 'Level 1 and Level 2 approvers must be different people.');
        keys.forEach((k) => seen.add(k));
    }
}

module.exports = { canView, assertCanView, workerRowFor, validateRoute };
