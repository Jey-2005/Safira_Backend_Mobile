// =============================================================================
// dashboard.routes.js  ->  /api/v1/dashboard
//   GET /filters   companies / plants the person may filter by
//   GET /          aggregated KPIs for one screen (no row dumps)
//
// Scope is decided on the server from the person's admin rows, never from the request:
//   admin          -> any company / plant (both filters optional)
//   company_admin  -> own company; plant filter optional (must belong to the company)
//   location_admin -> own plant(s); filters ignored
// =============================================================================

const express = require('express');
const db = require('../db');
const { HttpError, ok } = require('../lib/http');
const { z, parse, id } = require('../lib/validate');
const { ROLES, DASHBOARD_ROLES, DOC_APPROVER_ROLES, EXT_APPROVER_ROLES } = require('../lib/roles');
const { requireRole } = require('../auth/middleware');
const { isOverdue, permitEnd, localNow, LIVE_STATUSES, hhmm, day } = require('../lib/time');

const router = express.Router();
router.use(requireRole(...DASHBOARD_ROLES));

const Query = z.object({ company_id: id.optional(), plant_id: id.optional() });

/** { companies: int[] | null, plants: int[] | null, label } - null = no restriction */
async function resolveScope(person, q) {
    const admin = person.rowFor(ROLES.ADMIN);
    if (admin) {
        if (q.plant_id) {
            const plant = await db.one('SELECT id, company_id, plant_name FROM jsa_plant WHERE id = $1', [q.plant_id]);
            if (!plant) throw new HttpError(404, 'Plant not found.');
            return { companies: null, plants: [plant.id], label: plant.plant_name, role: ROLES.ADMIN };
        }
        if (q.company_id) {
            const c = await db.one('SELECT id, company_name FROM jsa_company WHERE id = $1', [q.company_id]);
            if (!c) throw new HttpError(404, 'Company not found.');
            return { companies: [c.id], plants: null, label: `${c.company_name} · all plants`, role: ROLES.ADMIN };
        }
        return { companies: null, plants: null, label: 'All companies · all plants', role: ROLES.ADMIN };
    }

    const companyAdmin = person.rowFor(ROLES.COMPANY_ADMIN);
    if (companyAdmin) {
        if (companyAdmin.company_id == null) throw new HttpError(403, 'Your account has no company assigned.');
        if (q.plant_id) {
            const plant = await db.one('SELECT id, plant_name FROM jsa_plant WHERE id = $1 AND company_id = $2', [q.plant_id, companyAdmin.company_id]);
            if (!plant) throw new HttpError(403, 'That plant is not part of your company.');
            return { companies: [companyAdmin.company_id], plants: [plant.id], label: plant.plant_name, role: ROLES.COMPANY_ADMIN };
        }
        return { companies: [companyAdmin.company_id], plants: null, label: `${companyAdmin.company_name || 'Your company'} · all plants`, role: ROLES.COMPANY_ADMIN };
    }

    const plants = person.plantsFor(ROLES.LOCATION_ADMIN);
    if (!plants.length) throw new HttpError(403, 'Your account has no plant assigned.');
    const names = person.rowsWith(ROLES.LOCATION_ADMIN).map((r) => r.plant_name).filter(Boolean);
    return { companies: null, plants, label: [...new Set(names)].join(', ') || 'Your plant', role: ROLES.LOCATION_ADMIN };
}

function scopeSql(alias, scope, params) {
    const where = [];
    if (scope.companies) { params.push(scope.companies); where.push(`${alias}.company_id = ANY($${params.length}::int[])`); }
    if (scope.plants) { params.push(scope.plants); where.push(`${alias}.plant_id = ANY($${params.length}::int[])`); }
    return where.join(' AND ') || 'TRUE';
}

router.get('/filters', async (req, res) => {
    const person = req.person;
    if (person.rowFor(ROLES.ADMIN)) {
        const [companies, plants] = await Promise.all([
            db.many('SELECT id, company_name AS name FROM jsa_company ORDER BY company_name'),
            db.many('SELECT id, company_id, plant_name AS name, plant_code AS code FROM jsa_plant ORDER BY plant_name'),
        ]);
        return ok(res, { canFilterCompany: true, canFilterPlant: true, companies, plants });
    }
    const ca = person.rowFor(ROLES.COMPANY_ADMIN);
    if (ca) {
        const plants = await db.many('SELECT id, company_id, plant_name AS name, plant_code AS code FROM jsa_plant WHERE company_id = $1 ORDER BY plant_name', [ca.company_id]);
        return ok(res, { canFilterCompany: false, canFilterPlant: true, companies: [], plants });
    }
    return ok(res, { canFilterCompany: false, canFilterPlant: false, companies: [], plants: [] });
});

router.get('/', async (req, res) => {
    const q = parse(Query, req.query, 'query');
    const person = req.person;
    const scope = await resolveScope(person, q);
    const today = localNow().date;

    const jp = [];
    const jWhere = scopeSql('d', scope, jp);
    jp.push(today);
    const jToday = `$${jp.length}`;
    const pp = [];
    const pWhere = scopeSql('p', scope, pp);
    pp.push(today);
    const todayParam = `$${pp.length}`;
    const lp = [];
    const lWhere = scopeSql('p', scope, lp);
    lp.push(LIVE_STATUSES);

    const [jsa, ptw, live] = await Promise.all([
        db.one(`
            -- JSAs have no "Closed" status. An Approved JSA is Active while its valid-until date
            -- (jsa_data.endDate, 'YYYY-MM-DD') is today or later, and Closed once it has passed.
            -- An Approved JSA without a readable end date counts as Active.
            WITH j AS (
                SELECT d.status,
                       CASE WHEN d.jsa_data->>'endDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN left(d.jsa_data->>'endDate', 10) END AS valid_to
                FROM jsa_document d WHERE ${jWhere}
            )
            SELECT COUNT(*) AS total,
                   COUNT(*) FILTER (WHERE status = 'Approved' AND (valid_to IS NULL OR valid_to >= ${jToday})) AS active,
                   COUNT(*) FILTER (WHERE status = 'Approved' AND valid_to < ${jToday}) AS closed,
                   COUNT(*) FILTER (WHERE status = 'Pending Approval') AS pending,
                   COUNT(*) FILTER (WHERE status = 'On Hold') AS on_hold,
                   COUNT(*) FILTER (WHERE status = 'Rejected') AS rejected
            FROM j`, jp),
        db.one(`
            SELECT COUNT(*) FILTER (WHERE p.status IN ('Pending Approval', 'On Hold')) AS pending,
                   COUNT(*) FILTER (WHERE p.permit_date = ${todayParam}::date) AS today
            FROM ptw_document p WHERE ${pWhere}`, pp),
        // Live permits are few (active + held); overdue needs the window, so read them
        db.many(`
            SELECT p.id, p.permit_number, p.permit_type, p.status, p.permit_date, p.work_window_start, p.work_window_end,
                   p.hold_reason, pl.plant_name, j.jsa_data->>'lineName' AS line_name
            FROM ptw_document p
            JOIN jsa_document j ON j.id = p.jsa_id
            LEFT JOIN jsa_plant pl ON pl.id = p.plant_id
            WHERE ${lWhere} AND p.status = ANY($${lp.length}::text[])`, lp),
    ]);

    const now = new Date();
    const overdue = live.filter((p) => isOverdue(p, now));
    const held = live.filter((p) => p.status === 'Held');

    // Attention list: held first, then the most overdue. Max 4 so the screen does not scroll.
    const attention = [
        ...held.map((p) => ({ p, kind: 'held', weight: 0 })),
        ...overdue.filter((p) => p.status !== 'Held').map((p) => ({ p, kind: 'overdue', weight: 1 })),
    ]
        .sort((a, b) => a.weight - b.weight || (permitEnd(a.p) || 0) - (permitEnd(b.p) || 0))
        .slice(0, 4)
        .map(({ p, kind }) => ({
            id: p.id,
            permitNumber: p.permit_number,
            kind,
            line: p.line_name || null,
            plant: p.plant_name || null,
            detail: kind === 'held' ? p.hold_reason || 'Held by Location Admin' : `Window ended ${hhmm(p.work_window_end)} · ${day(p.permit_date)}`,
        }));

    // Approvals waiting for the person (Location Admin / anyone who also approves)
    let myApprovals = null;
    if (person.has(...EXT_APPROVER_ROLES)) {
        const r = await db.one(`
            SELECT
              (SELECT COUNT(*) FROM jsa_document d JOIN jsa_approval a ON a.jsa_id = d.id AND a.step_level = d.current_approval_step
                 WHERE a.approver_id = ANY($1::int[]) AND d.status = 'Pending Approval' AND a.status = 'Pending' AND $2) AS jsa,
              (SELECT COUNT(*) FROM ptw_document p JOIN ptw_approval a ON a.ptw_id = p.id AND a.step_level = p.current_approval_step
                 WHERE a.approver_id = ANY($1::int[]) AND p.status = 'Pending Approval' AND a.status = 'Pending' AND $2) AS ptw,
              (SELECT COUNT(*) FROM ptw_document p JOIN ptw_extension_approval e ON e.ptw_id = p.id AND e.step_level = p.current_extension_step
                 WHERE e.approver_id = ANY($1::int[]) AND e.status = 'Pending' AND p.extension_status = 'Pending Extension Approval' AND p.status = 'Approved') AS ext
        `, [person.ids, person.has(...DOC_APPROVER_ROLES)]);
        myApprovals = { ...r, total: r.jsa + r.ptw + r.ext };
    }

    return ok(res, {
        scope: { label: scope.label, role: scope.role, companyId: q.company_id || null, plantId: q.plant_id || null },
        permits: {
            active: live.filter((p) => p.status === 'Approved').length,
            held: held.length,
            overdue: overdue.length,
            pending: ptw.pending,
            today: ptw.today,
        },
        jsas: { total: jsa.total, active: jsa.active, closed: jsa.closed, pending: jsa.pending, onHold: jsa.on_hold, rejected: jsa.rejected },
        attention,
        attentionTotal: held.length + overdue.filter((p) => p.status !== 'Held').length,
        myApprovals,
        updatedAt: now.toISOString(),
    });
});

module.exports = router;
