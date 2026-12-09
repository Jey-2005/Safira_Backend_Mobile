// =============================================================================
// shape.js - turns database rows into the compact objects the app renders.
// The app never sees raw jsa_data / ptw_data; it gets named, cleaned fields.
// =============================================================================

const { ROLE_LABELS } = require('../lib/roles');
const { hhmm, day, isOverdue, canExtend } = require('../lib/time');
const { groupAnswers } = require('../lib/checklist');
const { photoUrl } = require('../lib/uploads');

const asObj = (v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    if (typeof v === 'string' && v.trim()) {
        try {
            const parsed = JSON.parse(v);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }
    return {};
};
const str = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
const list = (v) => (Array.isArray(v) ? v : []);

// jsa_approval / ptw_approval store the verb; the app shows the outcome
const STEP_LABEL = { Approve: 'Approved', Reject: 'Rejected', Hold: 'On Hold', Pending: 'Pending' };

const PTW_STATUS_LABEL = { Approved: 'Active', Held: 'Held', 'Pending Approval': 'Pending Approval' };
const ptwStatusLabel = (s) => PTW_STATUS_LABEL[s] || s;

// ----------------------------------------------------------------------------- JSA
function jsaSummary(row, person) {
    const d = asObj(row.jsa_data);
    return {
        id: row.id,
        description: str(d.description),
        line: str(d.lineName),
        location: str(d.location),
        plant: str(d.plant) || row.plant_name || null,
        status: row.status,
        riskLevel: row.risk_level || 'Normal',
        createdAt: row.created_at,
        validFrom: str(d.preparedDate),
        validTo: str(d.endDate),
        initiatorName: row.initiator_name || null,
        isMine: person ? person.ids.includes(row.initiator_id) : false,
        step: row.current_approval_step ?? null,
        totalSteps: row.total_steps ?? null,
    };
}

function jsaDetail(row, person) {
    const d = asObj(row.jsa_data);
    const ppe = Object.entries(asObj(d.selectedPpe))
        .filter(([, items]) => Array.isArray(items) && items.length)
        .map(([group, items]) => ({ group, items: items.map(String) }));
    return {
        ...jsaSummary(row, person),
        company: str(d.company),
        departmentHead: str(d.deptHead),
        contractor: d.contractor ? `${d.contractor} (${d.contractorType || 'External'})` : 'Internal',
        contractorEmail: row.contractor_email || null,
        contractorVerified: !!row.is_contractor_verified,
        tools: str(d.tools),
        inspectionGuideline: str(d.guideline),
        inspectionFrequency: str(d.inspectionFreq),
        ppeVerifiedBy: d.ppeVerifierName ? `${d.ppeVerifierName} (${d.ppeGenId || '—'}), condition ${d.ppeCondition || '—'}` : null,
        permits: list(d.selectedPermits || d.permits).map(String),
        ppe,
        steps: list(d.steps)
            .filter((s) => String(s?.desc || '').trim())
            .map((s) => ({
                description: String(s.desc).trim(),
                hazards: list(s.hazards).map((h) => ({ hazard: str(h?.potential_hazard), control: str(h?.control_measure) })),
            })),
        team: list(d.teamMembers)
            .filter((m) => String(m?.name || '').trim())
            .map((m) => ({ name: str(m.name), company: str(m.company), department: str(m.dept), remarks: str(m.remarks) })),
    };
}

// ----------------------------------------------------------------------------- PTW
function ptwSummary(row, person, workerRow = null) {
    const j = asObj(row.jsa_data);
    return {
        id: row.id,
        permitNumber: row.permit_number,
        permitType: row.permit_type,
        status: row.status,
        statusLabel: ptwStatusLabel(row.status),
        permitDate: day(row.permit_date) || null,
        windowStart: hhmm(row.work_window_start) || null,
        windowEnd: hhmm(row.work_window_end) || null,
        isExtended: !!row.is_extended,
        extensionStatus: row.extension_status && row.extension_status !== 'Not Extended' ? row.extension_status : null,
        extensionUntil: hhmm(row.extension_until) || null,
        jsaId: row.jsa_id,
        description: str(row.job_description) || str(j.description),
        line: str(row.line_name) || str(j.lineName),
        location: str(j.location),
        plant: row.plant_name || str(j.plant),
        riskLevel: row.risk_level || 'Normal',
        initiatorName: row.initiator_name || null,
        isMine: person ? person.ids.includes(row.initiator_id) : false,
        holdReason: row.status === 'Held' ? row.hold_reason || null : null,
        heldByName: row.status === 'Held' ? row.held_by_name || null : null,
        overdue: isOverdue(row),
        // Actions this person may take (the server re-checks on submit)
        canClose: !!workerRow && ['Approved', 'Held'].includes(row.status),
        canExtend: !!workerRow && canExtend(row),
    };
}

function ptwDetail(row, person, workerRow = null) {
    const d = asObj(row.ptw_data);
    const answers = groupAnswers(d.checklist);
    const noCount = answers.reduce((n, g) => n + g.items.filter((i) => i.answer === 'No').length, 0);
    return {
        ...ptwSummary(row, person, workerRow),
        personsInvolved: row.persons_involved ?? null,
        namesInvolved: str(d.namesInvolved),
        contractorEmail: row.contractor_email || null,
        raisedBy: d.initiatorName ? `${d.initiatorName} (${d.initiatorGenId || '—'})` : row.initiator_name || null,
        workTypes: list(d.workTypes).map(String),
        loto: str(d.loto),
        toolBoxTalk: str(d.tbt),
        comments: str(d.comments),
        checklist: answers,
        checklistNoCount: noCount,
        extensionReason: str(row.extension_reason),
        extensionRequestedBy: row.extension_requested_by_name || null,
        lastHold: row.hold_reason ? { reason: row.hold_reason, by: row.held_by_name || null, at: row.held_at || null, active: row.status === 'Held' } : null,
        siteVerification: row.site_photo_path ? { by: row.site_photo_by_name || null, at: row.site_photo_at || null } : null,
        closure: ['Closed', 'Withdrawn'].includes(row.status) || row.closure_photo_path
            ? { by: row.closed_by_name || null, at: row.closed_at || null, remarks: str(row.closure_remarks) }
            : null,
        photos: [
            ['LOTO photo', d.lotoPhotoPath],
            ['Tool box talk photo', d.tbtPhotoPath],
            ['Site photo at approval', row.site_photo_path],
            ['Area after closure', row.closure_photo_path],
        ].map(([label, p]) => ({ label, url: photoUrl(p) })).filter((x) => x.url),
    };
}

// ----------------------------------------------------------------------------- timeline
const timelineStep = (s) => ({
    id: s.id,
    step: s.step_level,
    approverName: s.approver_name,
    role: ROLE_LABELS[s.approver_role] || s.approver_role,
    department: s.department || null,
    status: STEP_LABEL[s.status] || s.status,
    notes: s.notes || null,
    actionDate: s.action_date || null,
});
const holdEntry = (h) => ({
    id: h.id,
    action: h.action === 'Hold' ? 'Held' : 'Released',
    actorName: h.actor_name,
    remarks: h.remarks || null,
    at: h.created_at,
});

module.exports = { asObj, STEP_LABEL, jsaSummary, jsaDetail, ptwSummary, ptwDetail, timelineStep, holdEntry, ptwStatusLabel };
