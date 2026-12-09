// =============================================================================
// jsa.routes.js  ->  /api/v1/jsas
//   GET /        My JSAs (JSA initiator): JSAs of the initiator's plant, newest first
//   GET /:id     Full read-only JSA + approval route (anyone allowed to view it)
// Creating JSAs is web-only by design.
// =============================================================================

const express = require('express');
const db = require('../db');
const { ok } = require('../lib/http');
const { z, parse, id } = require('../lib/validate');
const { ROLES } = require('../lib/roles');
const { requireRole } = require('../auth/middleware');
const { assertCanView } = require('../services/access');
const { jsaSummary, jsaDetail, timelineStep } = require('../services/shape');

const router = express.Router();

const STATUSES = ['Pending Approval', 'Approved', 'On Hold', 'Rejected'];
const ListQuery = z.object({
    status: z.enum(['All', ...STATUSES]).default('All'),
    mine: z.enum(['true', 'false']).default('false'),
    q: z.string().trim().max(100).default(''),
    before: id.optional(), // keyset paging: rows with id < before
    limit: z.coerce.number().int().min(1).max(100).default(30),
});

router.get('/', requireRole(ROLES.INITIATOR), async (req, res) => {
    const q = parse(ListQuery, req.query, 'query');
    const person = req.person;
    const plants = person.plantsFor(ROLES.INITIATOR);

    // Scope: JSAs of the initiator's plant(s) (web rule) plus any the person raised elsewhere
    const params = [];
    const p = (value) => { params.push(value); return `$${params.length}`; };
    const where = [`(d.plant_id = ANY(${p(plants)}::int[]) OR d.initiator_id = ANY(${p(person.ids)}::int[]))`];
    if (q.mine === 'true') where.push(`d.initiator_id = ANY(${p(person.ids)}::int[])`);
    if (q.q) {
        const term = p(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        where.push(`(d.id::text ILIKE ${term} OR d.jsa_data->>'description' ILIKE ${term} OR d.jsa_data->>'lineName' ILIKE ${term} OR u.name ILIKE ${term})`);
    }
    const baseWhere = where.join(' AND ');
    const baseParams = [...params];
    if (q.status !== 'All') where.push(`d.status = ${p(q.status)}`);
    if (q.before) where.push(`d.id < ${p(q.before)}`);
    const limitParam = p(q.limit + 1);

    const rows = await db.many(`
        SELECT d.id, d.initiator_id, d.plant_id, d.company_id, d.risk_level, d.status, d.current_approval_step, d.created_at,
               json_build_object('description', d.jsa_data->>'description', 'lineName', d.jsa_data->>'lineName',
                                 'location', d.jsa_data->>'location', 'preparedDate', d.jsa_data->>'preparedDate',
                                 'endDate', d.jsa_data->>'endDate', 'plant', d.jsa_data->>'plant') AS jsa_data,
               u.name AS initiator_name,
               (SELECT COUNT(*) FROM jsa_approval x WHERE x.jsa_id = d.id) AS total_steps
        FROM jsa_document d
        JOIN jsa_user u ON u.id = d.initiator_id
        WHERE ${where.join(' AND ')}
        ORDER BY d.id DESC
        LIMIT ${limitParam}
    `, params);

    // Status chips: counts for the same scope + search, ignoring the status filter and paging
    const countRows = await db.many(`
        SELECT d.status, COUNT(*) AS n
        FROM jsa_document d JOIN jsa_user u ON u.id = d.initiator_id
        WHERE ${baseWhere}
        GROUP BY d.status
    `, baseParams);
    const counts = { All: 0, ...Object.fromEntries(STATUSES.map((s) => [s, 0])) };
    for (const r of countRows) {
        counts.All += r.n;
        if (r.status in counts) counts[r.status] = r.n;
    }

    const hasMore = rows.length > q.limit;
    const items = rows.slice(0, q.limit).map((r) => jsaSummary(r, person));
    return ok(res, { items, counts, nextCursor: hasMore ? items[items.length - 1].id : null });
});

router.get('/:id', async (req, res) => {
    const { id: jsaId } = parse(z.object({ id }), req.params, 'path');
    const person = req.person;

    const row = await db.one(`
        SELECT d.*, u.name AS initiator_name, pl.plant_name,
               (SELECT COUNT(*) FROM jsa_approval x WHERE x.jsa_id = d.id) AS total_steps,
               EXISTS (SELECT 1 FROM jsa_approval a WHERE a.jsa_id = d.id AND a.approver_id = ANY($2::int[])) AS on_route
        FROM jsa_document d
        JOIN jsa_user u ON u.id = d.initiator_id
        LEFT JOIN jsa_plant pl ON pl.id = d.plant_id
        WHERE d.id = $1
    `, [jsaId, person.ids]);
    assertCanView(person, row, row?.on_route);

    const timeline = await db.many(`
        SELECT a.id, a.step_level, a.status, a.notes, a.action_date,
               u.name AS approver_name, u.role AS approver_role, u.department
        FROM jsa_approval a
        JOIN jsa_user u ON u.id = a.approver_id
        WHERE a.jsa_id = $1
        ORDER BY a.step_level ASC
    `, [jsaId]);

    return ok(res, { jsa: jsaDetail(row, person), timeline: timeline.map(timelineStep) });
});

module.exports = router;
