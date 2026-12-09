// =============================================================================
// ptw.routes.js  ->  /api/v1/permits
//   GET  /                       My Work Permit (JSA initiator): permits of the initiator's plant
//   GET  /:id                    Full read-only permit + routes + hold log (anyone allowed to view it)
//   POST /:id/close              Close a live permit with a compulsory area photo (multipart)
//   GET  /:id/extension-options  End times and approvers for an extension request
//   POST /:id/extension          Request an extension (risk-based route)
// Raising permits is web-only by design.
// =============================================================================

const express = require('express');
const db = require('../db');
const { HttpError, ok } = require('../lib/http');
const { z, parse, id, trimmed } = require('../lib/validate');
const { ROLES } = require('../lib/roles');
const { hhmm, LIVE_STATUSES, MAX_EXTENSION_TIME, isNightPermit, extensionSlots } = require('../lib/time');
const { singlePhoto, checkPhoto, savePhoto, removePhoto } = require('../lib/uploads');
const { requireRole } = require('../auth/middleware');
const { assertCanView, workerRowFor, validateRoute } = require('../services/access');
const { ptwSummary, ptwDetail, jsaDetail, timelineStep, holdEntry, asObj } = require('../services/shape');
const { dispatch } = require('../services/notify');
const mail = require('../services/email/email_service');

const router = express.Router();
const IdParam = z.object({ id });

const FILTERS = {
    All: 'TRUE',
    Active: "p.status = 'Approved'",
    Held: "p.status = 'Held'",
    Pending: "p.status IN ('Pending Approval', 'On Hold')",
    Closed: "p.status = 'Closed'",
    Ended: "p.status IN ('Rejected', 'Withdrawn')",
};

const ListQuery = z.object({
    filter: z.enum(Object.keys(FILTERS)).default('All'),
    mine: z.enum(['true', 'false']).default('false'),
    q: z.string().trim().max(100).default(''),
    before: id.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
});

const jsaPlace = (jsaData) => {
    const j = asObj(jsaData);
    return { line_name: j.lineName || 'N/A', location: j.location || 'N/A' };
};

// ----------------------------------------------------------------------------- list
router.get('/', requireRole(ROLES.INITIATOR), async (req, res) => {
    const q = parse(ListQuery, req.query, 'query');
    const person = req.person;

    const params = [];
    const p = (value) => { params.push(value); return `$${params.length}`; };
    const where = [`(p.plant_id = ANY(${p(person.plantsFor(ROLES.INITIATOR))}::int[]) OR p.initiator_id = ANY(${p(person.ids)}::int[]))`];
    if (q.mine === 'true') where.push(`p.initiator_id = ANY(${p(person.ids)}::int[])`);
    if (q.q) {
        const term = p(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        where.push(`(p.permit_number ILIKE ${term} OR p.permit_type ILIKE ${term} OR p.jsa_id::text ILIKE ${term}
                     OR j.jsa_data->>'description' ILIKE ${term} OR j.jsa_data->>'lineName' ILIKE ${term} OR iu.name ILIKE ${term})`);
    }
    const baseWhere = where.join(' AND ');
    const baseParams = [...params];
    where.push(FILTERS[q.filter]);
    if (q.before) where.push(`p.id < ${p(q.before)}`);
    const limitParam = p(q.limit + 1);

    const from = `
        FROM ptw_document p
        JOIN jsa_document j ON j.id = p.jsa_id
        LEFT JOIN jsa_user iu ON iu.id = p.initiator_id`;
    const rows = await db.many(`
        SELECT p.id, p.jsa_id, p.plant_id, p.company_id, p.initiator_id, p.permit_number, p.permit_type, p.status,
               p.permit_date, p.work_window_start, p.work_window_end, p.is_extended, p.extension_status, p.extension_until,
               p.hold_reason, j.risk_level, j.jsa_data->>'lineName' AS line_name, j.jsa_data->>'description' AS job_description,
               iu.name AS initiator_name, hu.name AS held_by_name
        ${from}
        LEFT JOIN jsa_user hu ON hu.id = p.held_by
        WHERE ${where.join(' AND ')}
        ORDER BY p.id DESC
        LIMIT ${limitParam}
    `, params);

    const countRow = await db.one(`
        SELECT COUNT(*) AS "All",
               COUNT(*) FILTER (WHERE ${FILTERS.Active}) AS "Active",
               COUNT(*) FILTER (WHERE ${FILTERS.Held}) AS "Held",
               COUNT(*) FILTER (WHERE ${FILTERS.Pending}) AS "Pending",
               COUNT(*) FILTER (WHERE ${FILTERS.Closed}) AS "Closed",
               COUNT(*) FILTER (WHERE ${FILTERS.Ended}) AS "Ended"
        ${from}
        WHERE ${baseWhere}
    `, baseParams);

    const hasMore = rows.length > q.limit;
    const items = rows.slice(0, q.limit).map((r) => ptwSummary(r, person, workerRowFor(person, r)));
    return ok(res, { items, counts: countRow, nextCursor: hasMore ? items[items.length - 1].id : null });
});

// ----------------------------------------------------------------------------- detail
async function loadPermit(ptwId, personIds) {
    return db.one(`
        SELECT p.*, j.risk_level, j.jsa_data, j.status AS jsa_status, pl.plant_name,
               iu.name AS initiator_name, cu.name AS closed_by_name, hu.name AS held_by_name,
               ru.name AS extension_requested_by_name, su.name AS site_photo_by_name,
               (EXISTS (SELECT 1 FROM ptw_approval a WHERE a.ptw_id = p.id AND a.approver_id = ANY($2::int[]))
                OR EXISTS (SELECT 1 FROM ptw_extension_approval e WHERE e.ptw_id = p.id AND e.approver_id = ANY($2::int[]))) AS on_route
        FROM ptw_document p
        JOIN jsa_document j ON j.id = p.jsa_id
        LEFT JOIN jsa_plant pl ON pl.id = p.plant_id
        LEFT JOIN jsa_user iu ON iu.id = p.initiator_id
        LEFT JOIN jsa_user cu ON cu.id = p.closed_by
        LEFT JOIN jsa_user hu ON hu.id = p.held_by
        LEFT JOIN jsa_user ru ON ru.id = p.extension_requested_by
        LEFT JOIN jsa_user su ON su.id = p.site_photo_by
        WHERE p.id = $1
    `, [ptwId, personIds]);
}

async function permitTimeline(ptwId) {
    const [approvals, extension, holds] = await Promise.all([
        db.many(`
            SELECT a.id, a.step_level, a.status, a.notes, a.action_date, u.name AS approver_name, u.role AS approver_role, u.department
            FROM ptw_approval a JOIN jsa_user u ON u.id = a.approver_id
            WHERE a.ptw_id = $1 ORDER BY a.step_level`, [ptwId]),
        db.many(`
            SELECT e.id, e.step_level, e.status, e.notes, e.action_date, u.name AS approver_name, u.role AS approver_role, u.department
            FROM ptw_extension_approval e JOIN jsa_user u ON u.id = e.approver_id
            WHERE e.ptw_id = $1 ORDER BY e.step_level`, [ptwId]),
        db.many(`
            SELECT h.id, h.action, h.remarks, h.created_at, u.name AS actor_name
            FROM ptw_hold_log h JOIN jsa_user u ON u.id = h.actor_id
            WHERE h.ptw_id = $1 ORDER BY h.created_at, h.id`, [ptwId]),
    ]);
    return { approvals: approvals.map(timelineStep), extension: extension.map(timelineStep), holds: holds.map(holdEntry) };
}

router.get('/:id', async (req, res) => {
    const { id: ptwId } = parse(IdParam, req.params, 'path');
    const person = req.person;
    const row = await loadPermit(ptwId, person.ids);
    assertCanView(person, row, row?.on_route);
    const timeline = await permitTimeline(ptwId);
    const linkedJsa = { id: row.jsa_id, jsa_data: row.jsa_data, risk_level: row.risk_level, status: row.jsa_status, initiator_id: null };
    return ok(res, {
        permit: ptwDetail(row, person, workerRowFor(person, row)),
        timeline,
        // Lets the app show "linked JSA" without a second request
        linkedJsa: jsaDetail(linkedJsa, null),
    });
});

// ----------------------------------------------------------------------------- close
const CloseBody = z.object({
    remarks: trimmed(1000).optional().default(''),
    inspected: z.enum(['true'], { error: 'Confirm that you inspected the area and left it safe.' }),
});

router.post('/:id/close', requireRole(ROLES.INITIATOR), singlePhoto('photo'), async (req, res) => {
    const { id: ptwId } = parse(IdParam, req.params, 'path');
    const body = parse(CloseBody, req.body);
    checkPhoto(req.file); // type check BEFORE anything is written
    const person = req.person;

    let saved = null;
    let outbox;
    let permitNumber;
    try {
        await db.withTx(async (tx) => {
            const ptw = await tx.one('SELECT id, status, initiator_id, plant_id, company_id, permit_number, jsa_id FROM ptw_document WHERE id = $1 FOR UPDATE', [ptwId]);
            if (!ptw) throw new HttpError(404, 'Permit not found.');
            const closer = workerRowFor(person, ptw);
            if (!closer) throw new HttpError(403, "Only JSA initiators of this permit's plant can close it.");
            if (!LIVE_STATUSES.includes(ptw.status)) throw new HttpError(409, `Only an active or held permit can be closed. This one is ${ptw.status}.`);

            saved = await savePhoto(req.file, `closure_${ptwId}_`);
            await tx.query(`
                UPDATE ptw_document
                SET status = 'Closed', closure_photo_path = $1, closure_remarks = $2, closed_by = $3,
                    closed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                WHERE id = $4
            `, [saved.dbPath, body.remarks || null, closer.id, ptwId]);

            const info = await tx.one(`
                SELECT u.name AS initiator_name, u.email_id AS initiator_email, j.jsa_data
                FROM ptw_document p LEFT JOIN jsa_user u ON u.id = p.initiator_id LEFT JOIN jsa_document j ON j.id = p.jsa_id
                WHERE p.id = $1`, [ptwId]);
            const recipients = await tx.many(`
                SELECT email_id, name FROM jsa_user
                WHERE plant_id = $1 AND role IN ('ph_approver', 'location_admin') AND is_active = TRUE AND email_id IS NOT NULL
            `, [ptw.plant_id]);
            if (closer.id !== ptw.initiator_id && info?.initiator_email) recipients.push({ email_id: info.initiator_email, name: info.initiator_name || 'Initiator' });

            permitNumber = ptw.permit_number;
            outbox = recipients.map((r) => [r.email_id, `Permit Closed: Work Permit #${ptw.permit_number} Has Been Safely Closed`, mail.getPtwClosureEmailTemplate({
                recipient_name: r.name,
                permit_number: ptw.permit_number,
                ptw_id: ptwId,
                initiator_name: closer.name,
                closing_remark: body.remarks || 'No additional remarks.',
                ...jsaPlace(info?.jsa_data),
            })]);
        });
    } catch (e) {
        await removePhoto(saved?.absPath);
        throw e;
    }
    dispatch(outbox);
    return ok(res, { id: ptwId, status: 'Closed' }, `Permit ${permitNumber} closed. Plant Head and Location Admin have been notified.`);
});

// ----------------------------------------------------------------------------- extension
async function extensionContext(ptwId, person) {
    const ptw = await db.one(`
        SELECT p.id, p.status, p.permit_type, p.permit_number, p.initiator_id, p.plant_id, p.company_id,
               p.work_window_start, p.work_window_end, p.extension_status, j.risk_level
        FROM ptw_document p JOIN jsa_document j ON j.id = p.jsa_id WHERE p.id = $1`, [ptwId]);
    if (!ptw) throw new HttpError(404, 'Permit not found.');
    if (!workerRowFor(person, ptw)) throw new HttpError(403, "Only JSA initiators of this permit's plant can request an extension.");
    return ptw;
}

function extensionBlocker(ptw) {
    if (ptw.status === 'Held') return 'This permit is held by the Location Admin. It cannot be extended until it is released.';
    if (ptw.status !== 'Approved') return 'Only an active permit can be extended.';
    if (ptw.extension_status === 'Pending Extension Approval') return 'An extension request is already waiting for approval.';
    if (isNightPermit(ptw)) return 'Night permits cannot be extended.';
    if (!extensionSlots(ptw).length) return `The window already ends at or after ${MAX_EXTENSION_TIME}.`;
    return null;
}

// The route, in order. Plant Head only for High Risk work (same as web).
const routeSlots = (riskLevel) => [
    { key: 'lvl1', role: ROLES.LVL1, label: 'Level 1 approver', required: true },
    { key: 'lvl2', role: ROLES.LVL2, label: 'Level 2 approver', required: false },
    { key: 'hr', role: ROLES.HR, label: 'HR approver', required: true },
    ...(riskLevel === 'High Risk' ? [{ key: 'ph', role: ROLES.PLANT_HEAD, label: 'Plant Head (High Risk)', required: true }] : []),
    { key: 'location_admin', role: ROLES.LOCATION_ADMIN, label: 'Location Admin', required: true },
];

router.get('/:id/extension-options', requireRole(ROLES.INITIATOR), async (req, res) => {
    const { id: ptwId } = parse(IdParam, req.params, 'path');
    const ptw = await extensionContext(ptwId, req.person);
    const blocker = extensionBlocker(ptw);
    const slots = routeSlots(ptw.risk_level);
    const people = await db.many(`
        SELECT id, genid, name, role, department FROM jsa_user
        WHERE plant_id = $1 AND is_active = TRUE AND role = ANY($2::text[])
        ORDER BY name`, [ptw.plant_id, slots.map((s) => s.role)]);
    return ok(res, {
        permitNumber: ptw.permit_number,
        riskLevel: ptw.risk_level || 'Normal',
        currentEnd: hhmm(ptw.work_window_end),
        blocker,
        times: blocker ? [] : extensionSlots(ptw),
        route: slots.map((s) => ({
            ...s,
            options: people.filter((u) => u.role === s.role).map((u) => ({ id: u.id, name: u.name, department: u.department || null, genid: u.genid })),
        })),
    });
});

const ExtensionBody = z.object({
    reason: trimmed(1000).min(5, 'Say why the extension is needed (at least 5 characters).'),
    until: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick an end time.'),
    approvers: z.object({
        lvl1: id,
        lvl2: id.nullish(),
        hr: id,
        ph: id.nullish(),
        location_admin: id,
    }),
});

router.post('/:id/extension', requireRole(ROLES.INITIATOR), async (req, res) => {
    const { id: ptwId } = parse(IdParam, req.params, 'path');
    const body = parse(ExtensionBody, req.body);
    const person = req.person;

    const outbox = [];
    let permitNumber;
    await db.withTx(async (tx) => {
        const ptw = await tx.one(`
            SELECT p.*, j.risk_level, j.jsa_data FROM ptw_document p JOIN jsa_document j ON j.id = p.jsa_id
            WHERE p.id = $1 FOR UPDATE OF p`, [ptwId]);
        if (!ptw) throw new HttpError(404, 'Permit not found.');
        const requester = workerRowFor(person, ptw);
        if (!requester) throw new HttpError(403, "Only JSA initiators of this permit's plant can request an extension.");
        const blocker = extensionBlocker(ptw);
        if (blocker) throw new HttpError(409, blocker);
        if (!extensionSlots(ptw).includes(body.until)) {
            throw new HttpError(422, `Extension time must be after ${hhmm(ptw.work_window_end)} and no later than ${MAX_EXTENSION_TIME}.`);
        }

        const slots = routeSlots(ptw.risk_level)
            .map((s) => ({ ...s, id: body.approvers[s.key] ?? null }))
            .filter((s) => s.id != null || s.required);
        const missing = slots.find((s) => s.id == null);
        if (missing) throw new HttpError(422, `Choose the ${missing.label}.`);
        await validateRoute(tx, slots, ptw.plant_id);

        await tx.query(`
            UPDATE ptw_document
            SET extension_reason = $1, extension_until = $2, extension_status = 'Pending Extension Approval',
                current_extension_step = 1, extension_requested_by = $3, updated_at = CURRENT_TIMESTAMP
            WHERE id = $4`, [body.reason, body.until, requester.id, ptwId]);
        await tx.query('DELETE FROM ptw_extension_approval WHERE ptw_id = $1', [ptwId]);
        for (const [i, s] of slots.entries()) {
            await tx.query("INSERT INTO ptw_extension_approval (ptw_id, step_level, approver_id, status) VALUES ($1, $2, $3, 'Pending')", [ptwId, i + 1, s.id]);
        }

        const first = await tx.one('SELECT email_id, name FROM jsa_user WHERE id = $1', [slots[0].id]);
        permitNumber = ptw.permit_number;
        if (first) {
            outbox.push([first.email_id, `Action Required: Extension Request for PTW #${ptw.permit_number}`, mail.getPtwExtensionRequestEmailTemplate({
                approver_name: first.name,
                permit_number: ptw.permit_number,
                ptw_id: ptwId,
                initiator_name: requester.name,
                extension_until: body.until,
                extension_reason: body.reason,
                ...jsaPlace(ptw.jsa_data),
            })]);
        }
    });
    dispatch(outbox);
    return ok(res, { id: ptwId, extensionStatus: 'Pending Extension Approval' }, `Extension for ${permitNumber} sent to the Level 1 approver.`);
});

module.exports = router;
