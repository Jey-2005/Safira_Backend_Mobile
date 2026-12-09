// =============================================================================
// approval.routes.js  ->  /api/v1/approvals
//   GET  /summary                 counts for the tab badges
//   GET  /jsa | /ptw | /ext        items waiting at the person's step
//   GET  /live                     active + held permits of the Location Admin's plant(s)
//   POST /jsa/:id                  Approve | Hold | Reject   (notes required for Hold / Reject)
//   POST /ptw/:id                  Approve | Hold | Reject   (multipart; site photo required when
//                                  the step belongs to a Location Admin and the action is Approve)
//   POST /ext/:id                  Approve | Hold | Reject   (Hold is new on mobile, see README)
//   POST /live/:id/hold | /release Location Admin stops / restarts an active permit
//   GET  /history                  decisions the person has taken (JSA, permit, extension)
//
// Identity comes from the token. "My step" = a step assigned to ANY active row of
// the signed-in person (one person can hold several approver rows).
// =============================================================================

const express = require('express');
const db = require('../db');
const { HttpError, ok } = require('../lib/http');
const { z, parse, id, trimmed, action3 } = require('../lib/validate');
const { ROLES, DOC_APPROVER_ROLES, EXT_APPROVER_ROLES } = require('../lib/roles');
const { hhmm, LIVE_STATUSES } = require('../lib/time');
const { singlePhoto, checkPhoto, savePhoto, removePhoto } = require('../lib/uploads');
const { requireRole } = require('../auth/middleware');
const { jsaSummary, ptwSummary, asObj, STEP_LABEL, ptwStatusLabel } = require('../services/shape');
const { dispatch } = require('../services/notify');
const mail = require('../services/email/email_service');

const router = express.Router();
const IdParam = z.object({ id });
const NOTIFY_ONLY_ROLES = ['security_admin', 'hr_head'];

const DecisionBody = z.object({ action: action3, notes: trimmed(1000).optional().default('') })
    .refine((b) => b.action === 'Approve' || b.notes.length > 0, { message: 'Notes are mandatory for Hold or Reject. Tell the initiator what to fix.', path: ['notes'] });
const RemarksBody = z.object({ remarks: trimmed(1000).min(5, 'Give a reason of at least 5 characters.') });

const place = (jsaData) => {
    const j = asObj(jsaData);
    return { line_name: j.lineName || 'N/A', location: j.location || 'N/A' };
};
const jsaMailSummary = (jsaData) => {
    const j = asObj(jsaData);
    const permits = Array.isArray(j.selectedPermits) ? j.selectedPermits : [];
    return {
        job_desc: j.description || 'N/A',
        line_name: j.lineName || 'N/A',
        location: j.location || 'N/A',
        contractor_name: j.contractor || 'N/A',
        permit_types: permits.length ? permits.join(', ') : 'Standard Safety Review',
    };
};
const plantInfoRecipients = (tx, plantId) => tx.many(
    'SELECT email_id, name FROM jsa_user WHERE plant_id = $1 AND is_active = TRUE AND role = ANY($2::text[]) AND email_id IS NOT NULL',
    [plantId, NOTIFY_ONLY_ROLES],
);
const outcome = (action) => STEP_LABEL[action].toLowerCase();

// ============================================================================= lists
async function pendingJsas(person) {
    return db.many(`
        SELECT d.id, d.initiator_id, d.plant_id, d.risk_level, d.status, d.current_approval_step, d.created_at,
               json_build_object('description', d.jsa_data->>'description', 'lineName', d.jsa_data->>'lineName',
                                 'location', d.jsa_data->>'location', 'preparedDate', d.jsa_data->>'preparedDate',
                                 'endDate', d.jsa_data->>'endDate') AS jsa_data,
               a.step_level, u.name AS initiator_name,
               (SELECT COUNT(*) FROM jsa_approval x WHERE x.jsa_id = d.id) AS total_steps
        FROM jsa_document d
        JOIN jsa_approval a ON a.jsa_id = d.id AND a.step_level = d.current_approval_step
        JOIN jsa_user u ON u.id = d.initiator_id
        WHERE a.approver_id = ANY($1::int[]) AND d.status = 'Pending Approval' AND a.status = 'Pending'
        ORDER BY d.id ASC
    `, [person.ids]);
}

async function pendingPermits(person) {
    return db.many(`
        SELECT p.id, p.jsa_id, p.plant_id, p.initiator_id, p.permit_number, p.permit_type, p.permit_date, p.status,
               p.work_window_start, p.work_window_end, p.current_approval_step, p.ptw_data->'checklist' AS checklist,
               a.step_level, su.role AS step_role, j.risk_level, j.jsa_data->>'lineName' AS line_name,
               j.jsa_data->>'description' AS job_description, u.name AS initiator_name,
               (SELECT COUNT(*) FROM ptw_approval x WHERE x.ptw_id = p.id) AS total_steps
        FROM ptw_document p
        JOIN ptw_approval a ON a.ptw_id = p.id AND a.step_level = p.current_approval_step
        JOIN jsa_user su ON su.id = a.approver_id
        JOIN jsa_user u ON u.id = p.initiator_id
        JOIN jsa_document j ON j.id = p.jsa_id
        WHERE a.approver_id = ANY($1::int[]) AND p.status = 'Pending Approval' AND a.status = 'Pending'
        ORDER BY p.id ASC
    `, [person.ids]);
}

async function pendingExtensions(person) {
    return db.many(`
        SELECT p.id, p.jsa_id, p.plant_id, p.initiator_id, p.permit_number, p.permit_type, p.permit_date, p.status,
               p.work_window_start, p.work_window_end, p.extension_status, p.extension_until, p.extension_reason,
               p.current_extension_step, e.step_level, j.risk_level, j.jsa_data->>'lineName' AS line_name,
               j.jsa_data->>'description' AS job_description, u.name AS initiator_name, ru.name AS requested_by_name,
               (SELECT COUNT(*) FROM ptw_extension_approval x WHERE x.ptw_id = p.id) AS total_steps
        FROM ptw_document p
        JOIN ptw_extension_approval e ON e.ptw_id = p.id AND e.step_level = p.current_extension_step
        JOIN jsa_user u ON u.id = p.initiator_id
        LEFT JOIN jsa_user ru ON ru.id = p.extension_requested_by
        JOIN jsa_document j ON j.id = p.jsa_id
        WHERE e.approver_id = ANY($1::int[]) AND e.status = 'Pending'
          AND p.extension_status = 'Pending Extension Approval' AND p.status = 'Approved'
        ORDER BY p.id ASC
    `, [person.ids]);
}

async function livePermits(person) {
    const plants = person.plantsFor(ROLES.LOCATION_ADMIN);
    if (!plants.length) return [];
    return db.many(`
        SELECT p.id, p.jsa_id, p.plant_id, p.initiator_id, p.permit_number, p.permit_type, p.permit_date, p.status,
               p.work_window_start, p.work_window_end, p.is_extended, p.extension_status, p.extension_until,
               p.hold_reason, j.risk_level, j.jsa_data->>'lineName' AS line_name, j.jsa_data->>'description' AS job_description,
               u.name AS initiator_name, hu.name AS held_by_name, pl.plant_name
        FROM ptw_document p
        JOIN jsa_document j ON j.id = p.jsa_id
        JOIN jsa_user u ON u.id = p.initiator_id
        LEFT JOIN jsa_user hu ON hu.id = p.held_by
        LEFT JOIN jsa_plant pl ON pl.id = p.plant_id
        WHERE p.plant_id = ANY($1::int[]) AND p.status = ANY($2::text[])
        ORDER BY (p.status = 'Held') DESC, p.permit_date DESC, p.id DESC
    `, [plants, LIVE_STATUSES]);
}

const stepInfo = (r) => ({ step: r.step_level, totalSteps: r.total_steps, isFinal: Number(r.step_level) === Number(r.total_steps) });

const shapeJsa = (r, person) => ({ ...jsaSummary(r, person), ...stepInfo(r), kind: 'jsa' });
const shapePermit = (r, person) => {
    const answers = asObj(r.checklist);
    return {
        ...ptwSummary(r, person),
        ...stepInfo(r),
        kind: 'ptw',
        checklistNoCount: Object.values(answers).filter((a) => a === 'No').length,
        // The Location Admin's approval activates the permit, so it needs a site photo
        requiresSitePhoto: r.step_role === ROLES.LOCATION_ADMIN,
    };
};
const shapeExtension = (r, person) => ({
    ...ptwSummary(r, person),
    ...stepInfo(r),
    kind: 'ext',
    extensionUntil: hhmm(r.extension_until),
    extensionReason: r.extension_reason || null,
    requestedBy: r.requested_by_name || r.initiator_name,
});
const shapeLive = (r, person) => ({ ...ptwSummary(r, person), kind: 'live' });

const LISTS = {
    jsa: { roles: DOC_APPROVER_ROLES, load: pendingJsas, shape: shapeJsa },
    ptw: { roles: DOC_APPROVER_ROLES, load: pendingPermits, shape: shapePermit },
    ext: { roles: EXT_APPROVER_ROLES, load: pendingExtensions, shape: shapeExtension },
    live: { roles: [ROLES.LOCATION_ADMIN], load: livePermits, shape: shapeLive },
};

router.get('/summary', async (req, res) => {
    const person = req.person;
    const types = person.capabilities.approvalTypes;
    const entries = await Promise.all(types.map(async (t) => {
        const rows = await LISTS[t].load(person);
        return t === 'live'
            ? [['live', rows.length], ['held', rows.filter((r) => r.status === 'Held').length]]
            : [[t, rows.length]];
    }));
    const counts = Object.fromEntries(entries.flat());
    counts.total = (counts.jsa || 0) + (counts.ptw || 0) + (counts.ext || 0);
    return ok(res, counts);
});

for (const [type, def] of Object.entries(LISTS)) {
    router.get(`/${type}`, requireRole(...def.roles), async (req, res) => {
        const rows = await def.load(req.person);
        return ok(res, rows.map((r) => def.shape(r, req.person)));
    });
}

// ============================================================================= History
// Decisions the signed-in person has taken (on any of their approver rows), newest first:
// JSA steps, permit steps and extension steps. Keyset paging with an opaque cursor.
// JSA and permit decision rows are never deleted. A new extension request replaces the
// permit's previous extension route, so decisions on an earlier request drop out.
const KIND_RANK = { jsa: 1, ptw: 2, ext: 3 };
const DECISIONS = ['Approve', 'Hold', 'Reject'];
const HistoryQuery = z.object({
    type: z.enum(['all', 'jsa', 'ptw', 'ext']).default('all'),
    decision: z.enum(['All', ...DECISIONS]).default('All'),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
});

const encodeCursor = (r) => Buffer.from(JSON.stringify([r.cursor_ts, r.kind_rank, r.item_id])).toString('base64url');
function decodeCursor(raw) {
    try {
        const [ts, rank, itemId] = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(ts) || ![1, 2, 3].includes(rank) || !Number.isInteger(itemId)) throw new Error('shape');
        return { ts, rank, itemId };
    } catch {
        throw new HttpError(422, 'Invalid history cursor. Pull to refresh.', 'VALIDATION_FAILED');
    }
}

// One SELECT per kind with the same named columns (each may run alone), combined with UNION ALL.
// $1 = person's row ids, $2 = decisions to include
const HISTORY_SQL = {
    jsa: `
        SELECT 'jsa' AS kind, 1 AS kind_rank, a.id AS item_id, d.id AS doc_id, NULL::text AS permit_number, NULL::text AS permit_type,
               d.jsa_data->>'description' AS description, d.jsa_data->>'lineName' AS line_name, d.risk_level,
               d.status AS doc_status, NULL::text AS extension_status, NULL::text AS extension_until,
               a.step_level, (SELECT COUNT(*) FROM jsa_approval x WHERE x.jsa_id = d.id) AS total_steps,
               a.status AS decision, a.notes, a.action_date, u.name AS initiator_name
        FROM jsa_approval a JOIN jsa_document d ON d.id = a.jsa_id LEFT JOIN jsa_user u ON u.id = d.initiator_id
        WHERE a.approver_id = ANY($1::int[]) AND a.status = ANY($2::text[]) AND a.action_date IS NOT NULL`,
    ptw: `
        SELECT 'ptw' AS kind, 2 AS kind_rank, a.id AS item_id, p.id AS doc_id, p.permit_number, p.permit_type,
               j.jsa_data->>'description' AS description, j.jsa_data->>'lineName' AS line_name, j.risk_level,
               p.status AS doc_status, NULL::text AS extension_status, NULL::text AS extension_until,
               a.step_level, (SELECT COUNT(*) FROM ptw_approval x WHERE x.ptw_id = p.id) AS total_steps,
               a.status AS decision, a.notes, a.action_date, u.name AS initiator_name
        FROM ptw_approval a JOIN ptw_document p ON p.id = a.ptw_id JOIN jsa_document j ON j.id = p.jsa_id LEFT JOIN jsa_user u ON u.id = p.initiator_id
        WHERE a.approver_id = ANY($1::int[]) AND a.status = ANY($2::text[]) AND a.action_date IS NOT NULL`,
    ext: `
        SELECT 'ext' AS kind, 3 AS kind_rank, e.id AS item_id, p.id AS doc_id, p.permit_number, p.permit_type,
               j.jsa_data->>'description' AS description, j.jsa_data->>'lineName' AS line_name, j.risk_level,
               p.status AS doc_status, p.extension_status, p.extension_until::text AS extension_until,
               e.step_level, (SELECT COUNT(*) FROM ptw_extension_approval x WHERE x.ptw_id = p.id) AS total_steps,
               e.status AS decision, e.notes, e.action_date, COALESCE(ru.name, u.name) AS initiator_name
        FROM ptw_extension_approval e JOIN ptw_document p ON p.id = e.ptw_id JOIN jsa_document j ON j.id = p.jsa_id
        LEFT JOIN jsa_user u ON u.id = p.initiator_id LEFT JOIN jsa_user ru ON ru.id = p.extension_requested_by
        WHERE e.approver_id = ANY($1::int[]) AND e.status = ANY($2::text[]) AND e.action_date IS NOT NULL`,
};

const EXT_STATUS_LABEL = { 'Pending Extension Approval': 'Pending', Approved: 'Approved', Rejected: 'Rejected', 'On Hold': 'On Hold' };

function shapeHistory(r) {
    const currentStatus = r.kind === 'jsa' ? r.doc_status
        : r.kind === 'ptw' ? ptwStatusLabel(r.doc_status)
        : EXT_STATUS_LABEL[r.extension_status] || r.extension_status || 'Not extended';
    return {
        key: `${r.kind}-${r.item_id}`,
        kind: r.kind,
        id: r.doc_id,
        title: r.kind === 'jsa' ? `JSA #${r.doc_id}` : r.permit_number,
        permitType: r.permit_type,
        description: r.description || null,
        line: r.line_name || null,
        riskLevel: r.risk_level || 'Normal',
        step: r.step_level,
        totalSteps: r.total_steps,
        decision: STEP_LABEL[r.decision] || r.decision,
        notes: r.notes || null,
        actedAt: r.action_date,
        currentStatus,
        initiatorName: r.initiator_name || null,
        extensionUntil: r.extension_until ? hhmm(r.extension_until) : null,
    };
}

router.get('/history', requireRole(...EXT_APPROVER_ROLES), async (req, res) => {
    const q = parse(HistoryQuery, req.query, 'query');
    const person = req.person;
    const kinds = q.type === 'all' ? Object.keys(HISTORY_SQL) : [q.type];
    const union = kinds.map((k) => HISTORY_SQL[k]).join('\nUNION ALL\n');

    const params = [person.ids, q.decision === 'All' ? DECISIONS : [q.decision]];
    let after = '';
    if (q.cursor) {
        const c = decodeCursor(q.cursor);
        params.push(c.ts, c.rank, c.itemId);
        after = 'WHERE (h.action_date, h.kind_rank, h.item_id) < ($3::timestamp, $4::int, $5::int)';
    }
    params.push(q.limit + 1);

    const [rows, countRows] = await Promise.all([
        db.many(`
            SELECT h.*, to_char(h.action_date, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS cursor_ts
            FROM (${union}) h
            ${after}
            ORDER BY h.action_date DESC, h.kind_rank DESC, h.item_id DESC
            LIMIT $${params.length}`, params),
        // Counts for the decision chips (same type filter, all decisions, no paging)
        db.many(`SELECT h.decision, COUNT(*) AS n FROM (${union}) h GROUP BY h.decision`, [person.ids, DECISIONS]),
    ]);

    const counts = { All: 0, Approve: 0, Hold: 0, Reject: 0 };
    for (const r of countRows) {
        counts.All += r.n;
        counts[r.decision] = r.n;
    }
    const hasMore = rows.length > q.limit;
    const page = rows.slice(0, q.limit);
    return ok(res, { items: page.map(shapeHistory), counts, nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null });
});

// ============================================================================= JSA decision
router.post('/jsa/:id', requireRole(...DOC_APPROVER_ROLES), async (req, res) => {
    const { id: jsaId } = parse(IdParam, req.params, 'path');
    const { action, notes } = parse(DecisionBody, req.body);
    const person = req.person;
    const outbox = [];

    await db.withTx(async (tx) => {
        const doc = await tx.one('SELECT * FROM jsa_document WHERE id = $1 FOR UPDATE', [jsaId]);
        if (!doc) throw new HttpError(404, 'JSA not found.');
        if (doc.status !== 'Pending Approval') throw new HttpError(409, `This JSA is already ${doc.status}.`);

        const step = await tx.one(`
            UPDATE jsa_approval SET status = $1, notes = $2, action_date = CURRENT_TIMESTAMP
            WHERE jsa_id = $3 AND approver_id = ANY($4::int[]) AND step_level = $5 AND status = 'Pending'
            RETURNING approver_id`, [action, notes || null, jsaId, person.ids, doc.current_approval_step]);
        if (!step) throw new HttpError(403, 'This JSA is not waiting on your approval at this step.', 'NOT_YOUR_STEP');

        const actor = person.rows.find((r) => r.id === step.approver_id) || person.primary;
        const initiator = await tx.one('SELECT email_id, name FROM jsa_user WHERE id = $1', [doc.initiator_id]);
        const summary = jsaMailSummary(doc.jsa_data);
        const statusMail = (status) => mail.getStatusUpdateEmailTemplate({
            initiator_name: initiator?.name, jsa_id: jsaId, status, notes, job_desc: summary.job_desc, risk_level: doc.risk_level, line_name: summary.line_name,
        });

        if (action === 'Approve') {
            const nextStep = doc.current_approval_step + 1;
            const next = await tx.one(`
                SELECT u.email_id, u.name FROM jsa_approval a JOIN jsa_user u ON u.id = a.approver_id
                WHERE a.jsa_id = $1 AND a.step_level = $2`, [jsaId, nextStep]);
            if (next) {
                await tx.query('UPDATE jsa_document SET current_approval_step = $1 WHERE id = $2', [nextStep, jsaId]);
                outbox.push([next.email_id, `Action Required: JSA #${jsaId} Pending Your Approval`, mail.getApprovalRequestEmailTemplate({
                    approver_name: next.name, jsa_id: jsaId, initiator_name: initiator?.name || 'Initiator', risk_level: doc.risk_level, ...summary,
                })]);
            } else {
                await tx.query("UPDATE jsa_document SET status = 'Approved' WHERE id = $1", [jsaId]);
                if (initiator) outbox.push([initiator.email_id, `JSA #${jsaId} Approved`, statusMail('Approved')]);
                const j = asObj(doc.jsa_data);
                for (const rec of await plantInfoRecipients(tx, doc.plant_id)) {
                    outbox.push([rec.email_id, `For information: JSA #${jsaId} approved (${summary.line_name})`, mail.getJsaApprovedInfoEmailTemplate({
                        recipient_name: rec.name, jsa_id: jsaId, initiator_name: initiator?.name || 'Initiator', approved_by: actor.name,
                        risk_level: doc.risk_level, ...summary, valid_from: j.preparedDate || 'N/A', valid_to: j.endDate || 'N/A', plant_name: j.plant || 'N/A',
                    })]);
                }
            }
        } else {
            const newStatus = action === 'Reject' ? 'Rejected' : 'On Hold';
            await tx.query('UPDATE jsa_document SET status = $1 WHERE id = $2', [newStatus, jsaId]);
            if (initiator) outbox.push([initiator.email_id, `JSA #${jsaId} Status Update: ${newStatus}`, statusMail(newStatus)]);
        }
    });

    dispatch(outbox);
    return ok(res, { id: jsaId, action }, `JSA #${jsaId} ${outcome(action)}.`);
});

// ============================================================================= Permit decision
router.post('/ptw/:id', requireRole(...DOC_APPROVER_ROLES), singlePhoto('site_photo'), async (req, res) => {
    const { id: ptwId } = parse(IdParam, req.params, 'path');
    const { action, notes } = parse(DecisionBody, req.body);
    const person = req.person;
    if (req.file) checkPhoto(req.file);
    const outbox = [];
    let saved = null;
    let permitNumber;

    try {
        await db.withTx(async (tx) => {
            const doc = await tx.one(`
                SELECT p.*, j.jsa_data, u.name AS initiator_name, u.email_id AS initiator_email
                FROM ptw_document p
                LEFT JOIN jsa_document j ON j.id = p.jsa_id
                LEFT JOIN jsa_user u ON u.id = p.initiator_id
                WHERE p.id = $1 FOR UPDATE OF p`, [ptwId]);
            if (!doc) throw new HttpError(404, 'Permit not found.');
            if (doc.status !== 'Pending Approval') throw new HttpError(409, `This permit is already ${doc.status}.`);
            permitNumber = doc.permit_number;

            const step = await tx.one(`
                SELECT a.id, a.approver_id, u.role, u.name FROM ptw_approval a JOIN jsa_user u ON u.id = a.approver_id
                WHERE a.ptw_id = $1 AND a.approver_id = ANY($2::int[]) AND a.step_level = $3 AND a.status = 'Pending'`,
            [ptwId, person.ids, doc.current_approval_step]);
            if (!step) throw new HttpError(403, 'This permit is not waiting on your approval at this step.', 'NOT_YOUR_STEP');

            if (action === 'Approve' && step.role === ROLES.LOCATION_ADMIN) {
                if (!req.file) throw new HttpError(422, 'Attach a photo of the work site to approve this permit.', 'SITE_PHOTO_REQUIRED');
                saved = await savePhoto(req.file, `site_${ptwId}_`);
                await tx.query(`
                    UPDATE ptw_document SET site_photo_path = $1, site_photo_by = $2, site_photo_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3`, [saved.dbPath, step.approver_id, ptwId]);
            }
            await tx.query('UPDATE ptw_approval SET status = $1, notes = $2, action_date = CURRENT_TIMESTAMP WHERE id = $3', [action, notes || null, step.id]);

            const j = asObj(doc.jsa_data);
            const where = place(doc.jsa_data);
            const workWindow = `${hhmm(doc.work_window_start)} - ${hhmm(doc.work_window_end)}`;
            const initiatorName = doc.initiator_name || 'Initiator';
            const statusMail = (status) => mail.getPtwStatusUpdateEmailTemplate({
                initiator_name: initiatorName, permit_number: doc.permit_number, ptw_id: ptwId, status, notes, permit_type: doc.permit_type, work_window: workWindow,
            });

            if (action === 'Approve') {
                const nextStep = doc.current_approval_step + 1;
                const next = await tx.one(`
                    SELECT u.email_id, u.name FROM ptw_approval a JOIN jsa_user u ON u.id = a.approver_id
                    WHERE a.ptw_id = $1 AND a.step_level = $2`, [ptwId, nextStep]);
                if (next) {
                    await tx.query('UPDATE ptw_document SET current_approval_step = $1 WHERE id = $2', [nextStep, ptwId]);
                    outbox.push([next.email_id, `Action Required: PTW #${doc.permit_number} Pending Approval`, mail.getPtwApprovalRequestEmailTemplate({
                        approver_name: next.name, permit_number: doc.permit_number, ptw_id: ptwId, jsa_id: doc.jsa_id, initiator_name: initiatorName,
                        permit_type: doc.permit_type, permit_date: String(doc.permit_date).slice(0, 10), work_window: workWindow, ...where,
                        job_desc: j.description || 'N/A', contractor_email: doc.contractor_email, persons_involved: doc.persons_involved,
                    })]);
                } else {
                    await tx.query("UPDATE ptw_document SET status = 'Approved', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [ptwId]);
                    if (doc.initiator_email) outbox.push([doc.initiator_email, `PTW #${doc.permit_number} Approved`, statusMail('Approved')]);
                    const d = asObj(doc.ptw_data);
                    for (const rec of await plantInfoRecipients(tx, doc.plant_id)) {
                        outbox.push([rec.email_id, `For information: Work Permit ${doc.permit_number} is active (${where.line_name})`, mail.getPtwApprovedInfoEmailTemplate({
                            recipient_name: rec.name, permit_number: doc.permit_number, jsa_id: doc.jsa_id, initiator_name: initiatorName, approved_by: step.name,
                            permit_type: doc.permit_type, permit_date: String(doc.permit_date).slice(0, 10), work_window: workWindow, ...where,
                            job_desc: j.description || 'N/A', contractor_name: j.contractor || 'Internal', contractor_email: doc.contractor_email,
                            persons_involved: doc.persons_involved, names_involved: d.namesInvolved || 'N/A',
                            work_types: (Array.isArray(d.workTypes) ? d.workTypes : []).join(', ') || 'N/A', plant_name: j.plant || 'N/A',
                        })]);
                    }
                }
            } else {
                const newStatus = action === 'Reject' ? 'Rejected' : 'On Hold';
                await tx.query('UPDATE ptw_document SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newStatus, ptwId]);
                if (doc.initiator_email) outbox.push([doc.initiator_email, `PTW #${doc.permit_number} ${newStatus}`, statusMail(newStatus)]);
            }
        });
    } catch (e) {
        await removePhoto(saved?.absPath);
        throw e;
    }

    dispatch(outbox);
    return ok(res, { id: ptwId, action }, `${permitNumber} ${outcome(action)}.`);
});

// ============================================================================= Extension decision
// Hold (new on mobile): extension_status becomes 'On Hold' and the route stops. The
// initiator can send a fresh request, which replaces this route (web behaves the same
// for any non-pending extension).
router.post('/ext/:id', requireRole(...EXT_APPROVER_ROLES), async (req, res) => {
    const { id: ptwId } = parse(IdParam, req.params, 'path');
    const { action, notes } = parse(DecisionBody, req.body);
    const person = req.person;
    const outbox = [];
    let permitNumber;

    await db.withTx(async (tx) => {
        const ptw = await tx.one(`
            SELECT p.*, j.jsa_data, u.name AS initiator_name, u.email_id AS initiator_email,
                   ru.name AS requester_name, ru.email_id AS requester_email
            FROM ptw_document p
            LEFT JOIN jsa_document j ON j.id = p.jsa_id
            LEFT JOIN jsa_user u ON u.id = p.initiator_id
            LEFT JOIN jsa_user ru ON ru.id = p.extension_requested_by
            WHERE p.id = $1 FOR UPDATE OF p`, [ptwId]);
        if (!ptw) throw new HttpError(404, 'Permit not found.');
        permitNumber = ptw.permit_number;
        if (ptw.status === 'Held' && ptw.extension_status === 'Pending Extension Approval') {
            throw new HttpError(409, 'This permit is held by the Location Admin. Extension decisions are paused until it is released.');
        }
        if (ptw.extension_status !== 'Pending Extension Approval' || ptw.status !== 'Approved') {
            throw new HttpError(409, 'This permit has no extension waiting for approval.');
        }

        const step = await tx.one(`
            UPDATE ptw_extension_approval SET status = $1, notes = $2, action_date = CURRENT_TIMESTAMP
            WHERE ptw_id = $3 AND approver_id = ANY($4::int[]) AND step_level = $5 AND status = 'Pending'
            RETURNING id`, [action, notes || null, ptwId, person.ids, ptw.current_extension_step]);
        if (!step) throw new HttpError(403, 'This extension is not waiting on your approval at this step.', 'NOT_YOUR_STEP');

        const recipients = [[ptw.initiator_email, ptw.initiator_name]];
        if (ptw.requester_email && ptw.requester_email !== ptw.initiator_email) recipients.push([ptw.requester_email, ptw.requester_name]);
        const statusEmails = (status) => recipients.filter(([email]) => email).forEach(([email, name]) => outbox.push([
            email, `PTW Extension ${status}: #${ptw.permit_number}`, mail.getPtwExtensionStatusEmailTemplate({
                initiator_name: name || 'Initiator', permit_number: ptw.permit_number, ptw_id: ptwId, status, notes, extension_until: hhmm(ptw.extension_until),
            }),
        ]));

        if (action === 'Approve') {
            const nextStep = ptw.current_extension_step + 1;
            const next = await tx.one(`
                SELECT u.email_id, u.name FROM ptw_extension_approval a JOIN jsa_user u ON u.id = a.approver_id
                WHERE a.ptw_id = $1 AND a.step_level = $2`, [ptwId, nextStep]);
            if (next) {
                await tx.query('UPDATE ptw_document SET current_extension_step = $1 WHERE id = $2', [nextStep, ptwId]);
                outbox.push([next.email_id, `Action Required: PTW Extension #${ptw.permit_number} Pending Approval`, mail.getPtwExtensionRequestEmailTemplate({
                    approver_name: next.name, permit_number: ptw.permit_number, ptw_id: ptwId,
                    initiator_name: ptw.requester_name || ptw.initiator_name || 'Initiator',
                    extension_until: hhmm(ptw.extension_until), extension_reason: ptw.extension_reason, ...place(ptw.jsa_data),
                })]);
            } else {
                await tx.query(`
                    UPDATE ptw_document SET extension_status = 'Approved', is_extended = TRUE, work_window_end = extension_until, updated_at = CURRENT_TIMESTAMP
                    WHERE id = $1`, [ptwId]);
                statusEmails('Approved');
            }
        } else {
            const newStatus = action === 'Reject' ? 'Rejected' : 'On Hold';
            await tx.query('UPDATE ptw_document SET extension_status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newStatus, ptwId]);
            statusEmails(newStatus);
        }
    });

    dispatch(outbox);
    return ok(res, { id: ptwId, action }, `Extension for ${permitNumber} ${outcome(action)}.`);
});

// ============================================================================= Location Admin hold / release
async function holdOrRelease(req, res, isHold) {
    const { id: ptwId } = parse(IdParam, req.params, 'path');
    const { remarks } = parse(RemarksBody, req.body);
    const person = req.person;
    const [fromStatus, toStatus, verb] = isHold ? ['Approved', 'Held', 'Hold'] : ['Held', 'Approved', 'Release'];
    const outbox = [];
    let permitNumber;

    await db.withTx(async (tx) => {
        const ptw = await tx.one(`
            SELECT p.*, j.jsa_data, u.name AS initiator_name, u.email_id AS initiator_email
            FROM ptw_document p LEFT JOIN jsa_document j ON j.id = p.jsa_id LEFT JOIN jsa_user u ON u.id = p.initiator_id
            WHERE p.id = $1 FOR UPDATE OF p`, [ptwId]);
        if (!ptw) throw new HttpError(404, 'Permit not found.');
        const admin = person.rowsWith(ROLES.LOCATION_ADMIN).find((r) => r.plant_id != null && r.plant_id === ptw.plant_id);
        if (!admin) throw new HttpError(403, "Only the Location Admin of this permit's plant can hold or release it.");
        if (ptw.status !== fromStatus) {
            throw new HttpError(409, `Only ${isHold ? 'an active' : 'a held'} permit can be ${isHold ? 'held' : 'released'}. This one is ${ptw.status}.`);
        }
        permitNumber = ptw.permit_number;

        if (isHold) {
            await tx.query(`
                UPDATE ptw_document SET status = 'Held', held_by = $1, held_at = CURRENT_TIMESTAMP, hold_reason = $2, updated_at = CURRENT_TIMESTAMP
                WHERE id = $3`, [admin.id, remarks, ptwId]);
        } else {
            await tx.query("UPDATE ptw_document SET status = 'Approved', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [ptwId]);
        }
        await tx.query('INSERT INTO ptw_hold_log (ptw_id, action, actor_id, remarks) VALUES ($1, $2, $3, $4)', [ptwId, verb, admin.id, remarks]);

        const approvers = await tx.many(`
            SELECT DISTINCT u.id, u.name, u.email_id FROM jsa_user u
            WHERE u.is_active = TRUE AND u.email_id IS NOT NULL AND u.id <> ALL($1::int[]) AND (
                u.id IN (SELECT approver_id FROM ptw_approval WHERE ptw_id = $2 AND status = 'Approve')
                OR u.id IN (SELECT approver_id FROM ptw_extension_approval WHERE ptw_id = $2 AND status = 'Approve'))`,
        [person.ids, ptwId]);
        const initiators = [];
        if (ptw.initiator_email) initiators.push({ name: ptw.initiator_name, email_id: ptw.initiator_email });
        if (ptw.extension_requested_by && ptw.extension_requested_by !== ptw.initiator_id) {
            const requester = await tx.one('SELECT name, email_id FROM jsa_user WHERE id = $1 AND is_active = TRUE', [ptw.extension_requested_by]);
            if (requester?.email_id) initiators.push(requester);
        }

        const subject = isHold
            ? `STOP WORK: Permit ${ptw.permit_number} put on hold by Location Admin`
            : `Permit ${ptw.permit_number} released: work may resume`;
        const common = {
            permit_number: ptw.permit_number, action: verb, actor_name: admin.name, remarks, permit_type: ptw.permit_type,
            permit_date: String(ptw.permit_date).slice(0, 10), work_window: `${hhmm(ptw.work_window_start)} - ${hhmm(ptw.work_window_end)}`, ...place(ptw.jsa_data),
        };
        outbox.push(
            ...initiators.map((r) => [r.email_id, subject, mail.getPtwHoldEmailTemplate({ recipient_name: r.name, link_tab: 'My WorkPermit', ...common })]),
            ...approvers.map((r) => [r.email_id, subject, mail.getPtwHoldEmailTemplate({ recipient_name: r.name, link_tab: 'Approval of PTW', ...common })]),
        );
    });

    dispatch(outbox);
    return ok(res, { id: ptwId, status: toStatus, notified: outbox.length },
        `${permitNumber} ${isHold ? 'put on hold. Work must stop' : 'released. Work may resume'}.`);
}

router.post('/live/:id/hold', requireRole(ROLES.LOCATION_ADMIN), (req, res) => holdOrRelease(req, res, true));
router.post('/live/:id/release', requireRole(ROLES.LOCATION_ADMIN), (req, res) => holdOrRelease(req, res, false));

module.exports = router;
