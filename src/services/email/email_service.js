// =============================================================================
// email_service.js  (copied from the web backend; changes: local pyStr,
// extension status 'On Hold' styled as hold, mail can be switched off by MAIL_ENABLED)
// Email dispatch (Rane MasterApi) and every HTML notification template.
// Every user-supplied value is HTML-escaped inside the templates, so callers
// pass raw data. Template options use the same snake_case names as before.
// =============================================================================

require('dotenv').config({ quiet: true });
const { sendRaneEmail } = require('./rane_mail_client');
// str() of the Python version: None -> 'None', bool -> 'True'/'False'
function pyStr(value) {
    if (value === null || value === undefined) return 'None';
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
}

// -----------------------------------------------------------------------------
// Configuration
// Base URL of the React portal used in email buttons
// -----------------------------------------------------------------------------
const PORTAL_URL = (process.env.PORTAL_URL).replace(/\/+$/, '');

// -----------------------------------------------------------------------------
// Escaping and link helpers
// -----------------------------------------------------------------------------
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };

function _e(value, def = 'N/A') {
    if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return def;
    return pyStr(value).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

const _link = (tab) => `${PORTAL_URL}/?tab=${tab.replace(/ /g, '%20')}`;
const statusClass = (status) => (status === 'Approved' ? 'status-approved' : ['On Hold', 'Hold'].includes(status) ? 'status-hold' : 'status-rejected');
const riskBadge = (risk) => (risk === 'High Risk' ? 'badge-red' : 'badge-blue');

// -----------------------------------------------------------------------------
// Send (true on success, false on failure - same contract as before)
// -----------------------------------------------------------------------------
async function sendEmail(to_email, subject, html_content) {
    if (process.env.MAIL_ENABLED === 'false') {
        console.log(`[mail disabled] to=${to_email} subject=${subject}`);
        return true;
    }
    try {
        await sendRaneEmail({ to: to_email, subject, html_body: html_content });
        return true;
    } catch (e) {
        console.log(`Email dispatch error: ${e.message}`);
        return false;
    }
}

// -----------------------------------------------------------------------------
// Base layout
// -----------------------------------------------------------------------------
function _renderBaseEmail(header_title, sub_title, content_body, header_color = '#1e3a8a') {
    return `<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f8fafc; margin: 0; padding: 20px; }
        .card { max-width: 620px; margin: 0 auto; background: #ffffff; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 10px rgba(0,0,0,0.05); }
        .header { background-color: ${header_color}; color: #ffffff; padding: 22px 28px; text-align: left; border-bottom: 3px solid #2563eb; }
        .header h2 { margin: 0; font-size: 20px; font-weight: 700; color: #ffffff; }
        .header p { margin: 4px 0 0 0; font-size: 13px; color: #93c5fd; }
        .content { padding: 28px; color: #334155; line-height: 1.6; font-size: 14px; }
        .badge { display: inline-block; padding: 4px 10px; border-radius: 12px; font-size: 12px; font-weight: 700; text-transform: uppercase; }
        .badge-red { background-color: #fee2e2; color: #991b1b; border: 1px solid #f87171; }
        .badge-blue { background-color: #dbeafe; color: #1e40af; border: 1px solid #60a5fa; }
        .badge-green { background-color: #d1fae5; color: #065f46; border: 1px solid #34d399; }
        .badge-amber { background-color: #fef3c7; color: #92400e; border: 1px solid #fbbf24; }
        .details-table { width: 100%; border-collapse: separate; border-spacing: 0; margin: 18px 0; background-color: #f8fafc; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden; }
        .details-table tr:not(:last-child) td { border-bottom: 1px solid #e2e8f0; }
        .details-table td { padding: 12px 16px; font-size: 13.5px; vertical-align: top; }
        .details-table td.label { font-weight: 600; color: #475569; width: 34%; background-color: #f1f5f9; }
        .details-table td.value { color: #0f172a; word-break: break-word; }
        .btn { display: inline-block; padding: 12px 28px; background-color: #2563eb; color: #ffffff !important; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 14px; margin: 18px 0 10px 0; text-align: center; box-shadow: 0 2px 4px rgba(37, 99, 235, 0.2); }
        .status-banner { padding: 14px 18px; border-radius: 8px; font-weight: 700; font-size: 15px; margin: 16px 0; text-align: center; border: 1px solid transparent; }
        .status-approved { background-color: #ecfdf5; color: #065f46; border-color: #a7f3d0; }
        .status-rejected { background-color: #fef2f2; color: #991b1b; border-color: #fecaca; }
        .status-hold { background-color: #fffbeb; color: #92400e; border-color: #fde68a; }
        .notes-box { background-color: #fffbeb; border: 1px solid #fde68a; padding: 14px 18px; border-radius: 8px; margin: 16px 0; color: #78350f; font-size: 13.5px; }
        .notes-box strong { color: #92400e; display: block; margin-bottom: 4px; }
        .code-box { font-size: 32px; font-weight: 800; letter-spacing: 6px; color: #1e40af; background: #eff6ff; padding: 16px; text-align: center; border-radius: 8px; border: 2px dashed #60a5fa; margin: 20px 0; }
        .footer { background-color: #f1f5f9; padding: 16px 28px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; line-height: 1.5; }
        /* Compact contractor brief */
        .brief td { padding: 7px 12px !important; font-size: 12.5px !important; }
        .sec { margin: 18px 0 6px 0; font-size: 12px; font-weight: 700; color: #1e3a8a; text-transform: uppercase; letter-spacing: 0.04em; }
        .chip { display: inline-block; margin: 0 4px 4px 0; padding: 2px 8px; border-radius: 10px; background: #eff6ff; border: 1px solid #bfdbfe; color: #1e40af; font-size: 11.5px; font-weight: 600; }
        .steps { width: 100%; border-collapse: collapse; font-size: 12.5px; }
        .steps th { background: #1e3a8a; color: #ffffff; text-align: left; padding: 6px 8px; font-size: 11.5px; }
        .steps td { border-bottom: 1px solid #e2e8f0; padding: 6px 8px; vertical-align: top; }
        .steps td.step { background: #f1f5f9; font-weight: 700; color: #0f172a; }
    </style>
</head>
<body>
    <div class="card">
        <div class="header">
            <h2>${header_title}</h2>
            <p>${sub_title}</p>
        </div>
        <div class="content">
            ${content_body}
        </div>
        <div class="footer">
            <strong>Rane HSE &bull; Job Safety Analysis & Permit to Work Portal</strong><br>
            Automated System Notification &bull; Do not reply directly to this email
        </div>
    </div>
</body>
</html>`;
}

// -----------------------------------------------------------------------------
// JSA templates
// -----------------------------------------------------------------------------
function getApprovalRequestEmailTemplate({ approver_name, jsa_id, initiator_name, risk_level, job_desc, line_name = 'N/A', location = 'N/A', contractor_name = 'N/A', permit_types = 'N/A' }) {
    const badge_class = riskBadge(risk_level);
    const body = `
    <p>Dear <strong>${_e(approver_name)}</strong>,</p>
    <p>A Job Safety Analysis (JSA) worksheet has been submitted and requires your formal review and approval before work initiation.</p>
    
    <table class="details-table">
        <tr><td class="label">JSA ID:</td><td class="value"><strong>#${jsa_id}</strong></td></tr>
        <tr><td class="label">Initiated By:</td><td class="value">${_e(initiator_name)}</td></tr>
        <tr><td class="label">Risk Level:</td><td class="value"><span class="badge ${badge_class}">${_e(risk_level)}</span></td></tr>
        <tr><td class="label">Line / Equipment:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Work Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">Executing Contractor:</td><td class="value">${_e(contractor_name)}</td></tr>
        <tr><td class="label">Permit Types:</td><td class="value">${_e(permit_types)}</td></tr>
        <tr><td class="label">Job Description:</td><td class="value">${_e(job_desc)}</td></tr>
    </table>

    <div style="text-align: center;">
        <a href="${_link('Approval for JSA')}" class="btn">Click Here to Review & Action JSA</a>
    </div>
    `;
    return _renderBaseEmail('Job Safety Analysis Approval Request', `JSA Reference #${jsa_id}`, body);
}

function getStatusUpdateEmailTemplate({ initiator_name, jsa_id, status, notes = '', job_desc = 'N/A', risk_level = 'N/A', line_name = 'N/A' }) {
    const status_class = statusClass(status);
    const badge_class = riskBadge(risk_level);
    const notes_html = notes ? `<div class="notes-box"><strong>Approver Remarks / Instructions:</strong> ${_e(notes)}</div>` : '';
    const body = `
    <p>Dear <strong>${_e(initiator_name)}</strong>,</p>
    <p>The status of your Job Safety Analysis submission (JSA <strong>#${jsa_id}</strong>) has been updated by the approver.</p>
    
    <div class="status-banner ${status_class}">
        Status Updated To: ${_e(status)}
    </div>

    <table class="details-table">
        <tr><td class="label">JSA Reference:</td><td class="value"><strong>#${jsa_id}</strong></td></tr>
        <tr><td class="label">Risk Level:</td><td class="value"><span class="badge ${badge_class}">${_e(risk_level)}</span></td></tr>
        <tr><td class="label">Line / Equipment:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Job Description:</td><td class="value">${_e(job_desc)}</td></tr>
    </table>

    ${notes_html}

    <div style="text-align: center;">
        <a href="${_link('My JSAs')}" class="btn">View JSA Details in Portal</a>
    </div>
    `;
    return _renderBaseEmail('JSA Status Update', `JSA Reference #${jsa_id}`, body);
}

// Legacy short template. Kept for compatibility; the portal uses getContractorBriefEmailTemplate.
function getContractorVerificationEmailTemplate({ code, contractor_name = 'Contractor Representative', initiator_name = 'HSE Initiator', jsa_id = 'Draft / Pending', job_desc = 'N/A', line_name = 'N/A', location = 'N/A' }) {
    const body = `
    <p>Dear <strong>${_e(contractor_name)}</strong>,</p>
    <p>You have been identified as the executing contractor for an upcoming Job Safety Analysis (JSA). Please review the job details below before acknowledging the safety requirements.</p>

    <table class="details-table">
        <tr><td class="label">JSA ID:</td><td class="value"><strong>${_e(jsa_id)}</strong></td></tr>
        <tr><td class="label">JSA Initiator:</td><td class="value">${_e(initiator_name)}</td></tr>
        <tr><td class="label">Line / Equipment:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Work Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">Job Description:</td><td class="value">${_e(job_desc)}</td></tr>
    </table>

    <p>Your 6-digit contractor pre-job acknowledgment code is:</p>
    <div class="code-box">${_e(code)}</div>

    <p style="font-size: 13px; color: #64748b; text-align: center;">Please provide this verification code to the JSA Initiator to confirm that you have conducted pre-job safety review and safety brief with your team.</p>
    `;
    return _renderBaseEmail('Contractor Safety Verification Code', 'Pre-Job Review & Acknowledgment', body);
}

// -----------------------------------------------------------------------------
// Contractor brief (compact copy of JSA Page 1 + Page 2)
// Limits keep the email bounded even if a JSA is very large
// -----------------------------------------------------------------------------
const MAX_STEPS = 30;
const MAX_PAIRS = 8;
const MAX_TEXT = 400;
const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const jget = (obj, key) => (isDict(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : null);

function _clip(value) {
    const chars = [...(value ? pyStr(value) : '').trim()];
    return _e(chars.slice(0, MAX_TEXT).join('') + (chars.length > MAX_TEXT ? '…' : ''), '—');
}

const briefRow = (label, value) => `<tr><td class="label">${label}</td><td class="value">${_clip(value)}</td></tr>`;

function getContractorBriefEmailTemplate({ code, contractor_name = null, initiator_name = null, reference = 'Draft / Pending', jsa = null, ptw = null, valid_minutes = 60 }) {
    jsa = isDict(jsa) ? jsa : {};
    ptw = isDict(ptw) ? ptw : null;
    const risk = pyStr(jget(jsa, 'riskLevel') || 'Normal');
    const badge = riskBadge(risk);

    const validity = `${jget(jsa, 'preparedDate') || '—'} to ${jget(jsa, 'endDate') || '—'}`;
    const rows = [
        briefRow('Reference', reference),
        briefRow('Company / plant', `${jget(jsa, 'company') || '—'} / ${jget(jsa, 'plant') || '—'}`),
        briefRow('Line / equipment', jget(jsa, 'lineName')),
        briefRow('Location', jget(jsa, 'location')),
        briefRow('JSA validity', validity),
        `<tr><td class="label">Risk level</td><td class="value"><span class="badge ${badge}">${_e(risk)}</span></td></tr>`,
        briefRow('Contractor', `${jget(jsa, 'contractor') || contractor_name || '—'} (${jget(jsa, 'contractorType') || 'External'})`),
        briefRow('JSA initiator', initiator_name),
        briefRow('Department head', jget(jsa, 'deptHead')),
        briefRow('Tools & equipment', jget(jsa, 'tools')),
        briefRow('Tool inspection', `${jget(jsa, 'guideline') || '—'}; frequency: ${jget(jsa, 'inspectionFreq') || '—'}`),
    ];
    if (ptw) {
        rows.push(
            briefRow('Permit type', jget(ptw, 'permit_type')),
            briefRow('Permit date / window', `${jget(ptw, 'permit_date') || '—'}, ${jget(ptw, 'work_window') || '—'}`),
            briefRow('Work under this permit', (jget(ptw, 'work_types') || []).map(pyStr).join(', ') || '—'),
            briefRow('Persons involved', jget(ptw, 'persons_involved')),
        );
    }

    const permits = jget(jsa, 'selectedPermits') || [];
    const permit_html = permits.map((p) => `<span class="chip">${_clip(p)}</span>`).join('') || '<span>None declared</span>';

    const ppe = jget(jsa, 'selectedPpe') || {};
    const ppe_rows = Object.entries(ppe)
        .filter(([, items]) => Array.isArray(items) && items.length)
        .map(([group, items]) => `<tr><td class="label">${_clip(group)}</td><td class="value">${_clip(items.map(pyStr).join(', '))}</td></tr>`)
        .join('') || '<tr><td class="value" colspan="2">No PPE recorded</td></tr>';

    const steps = (jget(jsa, 'steps') || []).filter((s) => isDict(s) && pyStr(jget(s, 'desc') || '').trim());
    const step_rows = [];
    steps.slice(0, MAX_STEPS).forEach((step, idx) => {
        step_rows.push(`<tr><td class="step" colspan="2">${idx + 1}. ${_clip(jget(step, 'desc'))}</td></tr>`);
        const pairs = (jget(step, 'hazards') || []).filter(isDict).slice(0, MAX_PAIRS);
        pairs.forEach((h) => step_rows.push(`<tr><td>${_clip(jget(h, 'potential_hazard'))}</td><td>${_clip(jget(h, 'control_measure'))}</td></tr>`));
        if (!pairs.length) step_rows.push('<tr><td colspan="2" style="color:#64748b;">No hazards recorded for this step</td></tr>');
    });
    const more = steps.length > MAX_STEPS ? `<p style="font-size:12px;color:#64748b;">+ ${steps.length - MAX_STEPS} more step(s) in the portal record.</p>` : '';
    const steps_html = step_rows.length
        ? `<table class="steps"><tr><th style="width:50%">Hazard</th><th>Control measure</th></tr>${step_rows.join('')}</table>${more}`
        : '<p style="font-size:12.5px;color:#64748b;">No job steps were recorded (General / Sunday-Holiday work).</p>';

    const body = `
    <p>Dear <strong>${_e(contractor_name || jget(jsa, 'contractor'), 'Contractor Representative')}</strong>,</p>
    <p style="margin:0 0 6px 0;">You are the executing contractor for the job below. This email is your copy of the Job Safety Analysis.
    Brief your team on every hazard and control, then read the code at the end back to <strong>${_e(initiator_name, 'the initiator')}</strong>.</p>

    <div class="sec">Job at a glance</div>
    <table class="details-table brief" style="margin-top:0;">${rows.join('')}</table>

    <div class="sec">Job description</div>
    <div style="font-size:12.5px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 12px;">${_clip(jget(jsa, 'description'))}</div>

    <div class="sec">Work permits required</div>
    <div>${permit_html}</div>

    <div class="sec">PPE required</div>
    <table class="details-table brief" style="margin-top:0;">${ppe_rows}</table>

    <div class="sec">Job steps, hazards and controls</div>
    ${steps_html}

    <div class="sec">Your acknowledgement code</div>
    <div class="code-box" style="margin-top:6px;">${_e(code)}</div>
    <p style="font-size:12.5px;color:#475569;text-align:center;margin:0;">
        Valid for ${Math.trunc(valid_minutes)} minutes. Share it only after the safety brief is done.<br>
        If site conditions differ from this JSA, <strong>stop work</strong> and contact the initiator.
    </p>
    `;
    return _renderBaseEmail('Contractor Safety Brief & Acknowledgement', `${_e(reference)} &bull; Pre-job review`, body);
}

// -----------------------------------------------------------------------------
// Permit to Work templates
// -----------------------------------------------------------------------------
function getPtwApprovalRequestEmailTemplate({ approver_name, permit_number, ptw_id, jsa_id, initiator_name, permit_type, permit_date, work_window, line_name = 'N/A', location = 'N/A', job_desc = 'N/A', contractor_email = 'N/A', persons_involved = 1 }) {
    const body = `
    <p>Dear <strong>${_e(approver_name)}</strong>,</p>
    <p>A new Permit to Work (<strong>${_e(permit_number)}</strong>) has been raised against approved JSA <strong>#${jsa_id}</strong> and requires your authorization prior to work start.</p>

    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">JSA Reference:</td><td class="value">#${jsa_id}</td></tr>
        <tr><td class="label">Initiator:</td><td class="value">${_e(initiator_name)}</td></tr>
        <tr><td class="label">Permit Category:</td><td class="value"><span class="badge badge-blue">${_e(permit_type)}</span></td></tr>
        <tr><td class="label">Permit Date:</td><td class="value">${_e(permit_date)}</td></tr>
        <tr><td class="label">Work Window:</td><td class="value">${_e(work_window)}</td></tr>
        <tr><td class="label">Line / Area:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">Personnel Count:</td><td class="value">${_e(persons_involved)} Person(s)</td></tr>
        <tr><td class="label">Contractor Contact:</td><td class="value">${_e(contractor_email)}</td></tr>
        <tr><td class="label">Job Scope:</td><td class="value">${_e(job_desc)}</td></tr>
    </table>

    <div style="text-align: center;">
        <a href="${_link('Approval of PTW')}" class="btn">Click Here to Review & Action PTW</a>
    </div>
    `;
    return _renderBaseEmail('Work Permit Authorization Request', `Permit ${_e(permit_number)}`, body);
}

function getPtwStatusUpdateEmailTemplate({ initiator_name, permit_number, ptw_id, status, notes = '', permit_type = 'N/A', work_window = 'N/A' }) {
    const status_class = statusClass(status);
    const notes_html = notes ? `<div class="notes-box"><strong>Approver Remarks / Feedback:</strong> ${_e(notes)}</div>` : '';
    const body = `
    <p>Dear <strong>${_e(initiator_name)}</strong>,</p>
    <p>Your Permit to Work (<strong>${_e(permit_number)}</strong>) status has been updated.</p>

    <div class="status-banner ${status_class}">
        Permit Status: ${_e(status)}
    </div>

    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">Permit Category:</td><td class="value">${_e(permit_type)}</td></tr>
        <tr><td class="label">Work Window:</td><td class="value">${_e(work_window)}</td></tr>
    </table>

    ${notes_html}

    <div style="text-align: center;">
        <a href="${_link('My WorkPermit')}" class="btn">View Permit in Portal</a>
    </div>
    `;
    return _renderBaseEmail('Work Permit Status Update', `Permit ${_e(permit_number)}`, body);
}

function getPtwClosureEmailTemplate({ recipient_name, permit_number, ptw_id, initiator_name, closing_remark = '', line_name = 'N/A', location = 'N/A' }) {
    const body = `
    <p>Dear <strong>${_e(recipient_name)}</strong>,</p>
    <p>The Permit to Work <strong>${_e(permit_number)}</strong> has been formally closed by the initiator following task completion and physical site safety verification.</p>

    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">Closed By:</td><td class="value">${_e(initiator_name)}</td></tr>
        <tr><td class="label">Line / Area:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">Closing Remarks:</td><td class="value">${_e(closing_remark, 'Site cleaned and restored to safe operational state.')}</td></tr>
    </table>

    <p style="font-size: 13px; color: #475569;">The site restoration photograph has been uploaded and archived in the portal record.</p>

    <div style="text-align: center;">
        <a href="${_link('Approval of PTW')}" class="btn">View Closed Permit Archives</a>
    </div>
    `;
    return _renderBaseEmail('Work Permit Safely Closed', `Permit ${_e(permit_number)}`, body, '#059669');
}

function getPtwExtensionRequestEmailTemplate({ approver_name, permit_number, ptw_id, initiator_name, extension_until, extension_reason, line_name = 'N/A', location = 'N/A' }) {
    const body = `
    <p>Dear <strong>${_e(approver_name)}</strong>,</p>
    <p>An extension request has been submitted for Work Permit <strong>${_e(permit_number)}</strong> and requires your safety review.</p>

    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">Requested By:</td><td class="value">${_e(initiator_name)}</td></tr>
        <tr><td class="label">Extend Work Until:</td><td class="value"><strong>${_e(extension_until)}</strong></td></tr>
        <tr><td class="label">Line / Equipment:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">Reason for Extension:</td><td class="value">${_e(extension_reason)}</td></tr>
    </table>

    <div style="text-align: center;">
        <a href="${_link('Approval of PTW')}" class="btn">Click Here to Review & Action Extension</a>
    </div>
    `;
    return _renderBaseEmail('Work Permit Extension Authorization', `Permit ${_e(permit_number)}`, body, '#d97706');
}

function getPtwExtensionStatusEmailTemplate({ initiator_name, permit_number, ptw_id, status, notes = '', extension_until = 'N/A' }) {
    // Mobile API adds 'On Hold' for extensions; statusClass() styles it amber
    const status_class = statusClass(status);
    const notes_html = notes ? `<div class="notes-box"><strong>Approver Remarks:</strong> ${_e(notes)}</div>` : '';
    const body = `
    <p>Dear <strong>${_e(initiator_name)}</strong>,</p>
    <p>Your extension request for Work Permit <strong>${_e(permit_number)}</strong> has been <strong>${_e(status)}</strong>.</p>

    <div class="status-banner ${status_class}">
        Extension Status: ${_e(status)}
    </div>

    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">Extended End Time:</td><td class="value">${_e(extension_until)}</td></tr>
    </table>

    ${notes_html}

    <div style="text-align: center;">
        <a href="${_link('My WorkPermit')}" class="btn">View Permit Details</a>
    </div>
    `;
    return _renderBaseEmail('Work Permit Extension Status', `Permit ${_e(permit_number)}`, body);
}

function getPtwOverdueEmailTemplate({ initiator_name, permit_number, ptw_id, work_window_end, permit_date = 'N/A' }) {
    const body = `
    <p>Dear <strong>${_e(initiator_name)}</strong>,</p>
    <p><strong style="color:#dc2626;">URGENT SAFETY ACTION REQUIRED:</strong> Your active Work Permit <strong>${_e(permit_number)}</strong> reached its authorized end time (<strong>${_e(work_window_end)}</strong>) on <strong>${_e(permit_date)}</strong> and has not yet been formally closed.</p>

    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">Scheduled End Time:</td><td class="value">${_e(work_window_end)}</td></tr>
        <tr><td class="label">Permit Date:</td><td class="value">${_e(permit_date)}</td></tr>
    </table>

    <div class="notes-box" style="background-color: #fef2f2; border-color: #fecaca; color: #991b1b;">
        <strong>Immediate Action Checklist:</strong><br>
        1. Stop all physical work under this permit.<br>
        2. Inspect the work area and ensure all tools, equipment, and LOTO isolations are removed.<br>
        3. Capture a clear photograph of the restored site.<br>
        4. Access the portal and click <strong>Close Permit</strong>.
    </div>

    <div style="text-align: center;">
        <a href="${_link('My WorkPermit')}" class="btn" style="background-color:#dc2626 !important;">Close Permit Immediately</a>
    </div>
    `;
    return _renderBaseEmail('URGENT: Work Permit Requires Immediate Closure', `Permit ${_e(permit_number)}`, body, '#dc2626');
}

// -----------------------------------------------------------------------------
// Information-only notifications (security_admin, hr_head)
// These recipients have no portal pages, so the emails carry no action button.
// -----------------------------------------------------------------------------
const _INFO_NOTE = '<p style="font-size: 12.5px; color: #64748b; margin-top: 18px;">This email is for your information only. '
    + 'No action is needed and there is no portal page for this notification.</p>';

function getJsaApprovedInfoEmailTemplate({ recipient_name, jsa_id, initiator_name, approved_by, risk_level = 'N/A', job_desc = 'N/A', line_name = 'N/A', location = 'N/A', contractor_name = 'N/A', permit_types = 'N/A', valid_from = 'N/A', valid_to = 'N/A', plant_name = 'N/A' }) {
    const badge_class = riskBadge(risk_level);
    const body = `
    <p>Dear <strong>${_e(recipient_name)}</strong>,</p>
    <p>Job Safety Analysis <strong>#${jsa_id}</strong> for <strong>${_e(plant_name)}</strong> has completed its approval route.
    Work permits can now be raised against it for the dates below.</p>

    <div class="status-banner status-approved">JSA fully approved</div>

    <table class="details-table">
        <tr><td class="label">JSA Reference:</td><td class="value"><strong>#${jsa_id}</strong></td></tr>
        <tr><td class="label">Plant:</td><td class="value">${_e(plant_name)}</td></tr>
        <tr><td class="label">Risk Level:</td><td class="value"><span class="badge ${badge_class}">${_e(risk_level)}</span></td></tr>
        <tr><td class="label">Valid:</td><td class="value">${_e(valid_from)} to ${_e(valid_to)}</td></tr>
        <tr><td class="label">Line / Equipment:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Work Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">Contractor:</td><td class="value">${_e(contractor_name)}</td></tr>
        <tr><td class="label">Permit Types:</td><td class="value">${_e(permit_types)}</td></tr>
        <tr><td class="label">Initiated By:</td><td class="value">${_e(initiator_name)}</td></tr>
        <tr><td class="label">Final Approval By:</td><td class="value">${_e(approved_by)}</td></tr>
        <tr><td class="label">Job Description:</td><td class="value">${_e(job_desc)}</td></tr>
    </table>
    ${_INFO_NOTE}
    `;
    return _renderBaseEmail('JSA Approved: For Your Information', `JSA Reference #${jsa_id}`, body, '#065f46');
}

function getPtwApprovedInfoEmailTemplate({ recipient_name, permit_number, jsa_id, initiator_name, approved_by, permit_type = 'N/A', permit_date = 'N/A', work_window = 'N/A', line_name = 'N/A', location = 'N/A', job_desc = 'N/A', contractor_name = 'N/A', contractor_email = 'N/A', persons_involved = null, names_involved = 'N/A', work_types = 'N/A', plant_name = 'N/A' }) {
    const body = `
    <p>Dear <strong>${_e(recipient_name)}</strong>,</p>
    <p>Permit to Work <strong>${_e(permit_number)}</strong> at <strong>${_e(plant_name)}</strong> is now <strong>active</strong>.
    The details below cover who will be on site, where, and when.</p>

    <div class="status-banner status-approved">Permit fully approved and active</div>

    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">JSA Reference:</td><td class="value">#${jsa_id}</td></tr>
        <tr><td class="label">Plant:</td><td class="value">${_e(plant_name)}</td></tr>
        <tr><td class="label">Permit Category:</td><td class="value"><span class="badge badge-blue">${_e(permit_type)}</span></td></tr>
        <tr><td class="label">Permit Date:</td><td class="value">${_e(permit_date)}</td></tr>
        <tr><td class="label">Work Window:</td><td class="value">${_e(work_window)}</td></tr>
        <tr><td class="label">Work Types:</td><td class="value">${_e(work_types)}</td></tr>
        <tr><td class="label">Line / Area:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">Contractor:</td><td class="value">${_e(contractor_name)} (${_e(contractor_email)})</td></tr>
        <tr><td class="label">Personnel:</td><td class="value">${_e(persons_involved)} person(s): ${_e(names_involved)}</td></tr>
        <tr><td class="label">Raised By:</td><td class="value">${_e(initiator_name)}</td></tr>
        <tr><td class="label">Final Approval By:</td><td class="value">${_e(approved_by)}</td></tr>
        <tr><td class="label">Job Scope:</td><td class="value">${_e(job_desc)}</td></tr>
    </table>
    ${_INFO_NOTE}
    `;
    return _renderBaseEmail('Work Permit Active: For Your Information', `Permit ${_e(permit_number)}`, body, '#065f46');
}

// -----------------------------------------------------------------------------
// Post-approval hold / release of an active permit (location_admin)
// action is 'Hold' or 'Release'. Hold = stop work now; Release = work may resume.
// -----------------------------------------------------------------------------
const HOLD_CHECKLIST = `
    <div class="notes-box" style="background-color: #fef2f2; border-color: #fecaca; color: #991b1b;">
        <strong>What happens now:</strong>
        1. All work under this permit stops immediately.<br>
        2. Make the area safe and correct the points in the hold reason.<br>
        3. Work resumes only after the Location Admin releases the permit. The permit can still be closed if the job is abandoned.
    </div>`;

function getPtwHoldEmailTemplate({ recipient_name, permit_number, action, actor_name, remarks, permit_type = 'N/A', permit_date = 'N/A', work_window = 'N/A', line_name = 'N/A', location = 'N/A', link_tab = 'My WorkPermit' }) {
    const isHold = action === 'Hold';
    const intro = isHold
        ? `Location Admin <strong>${_e(actor_name)}</strong> has put the active Work Permit <strong>${_e(permit_number)}</strong> <strong>on hold</strong> because the work on site is not being done as approved.`
        : `Location Admin <strong>${_e(actor_name)}</strong> has <strong>released</strong> Work Permit <strong>${_e(permit_number)}</strong>. Work may resume within the original permit window.`;
    const banner = isHold
        ? '<div class="status-banner status-hold">Permit on hold: stop work</div>'
        : '<div class="status-banner status-approved">Permit released: work may resume</div>';
    const checklist = isHold ? HOLD_CHECKLIST : '';
    const [title, color] = isHold ? ['Work Permit Put On Hold', '#b45309'] : ['Work Permit Released From Hold', '#059669'];

    const body = `
    <p>Dear <strong>${_e(recipient_name)}</strong>,</p>
    <p>${intro}</p>
    ${banner}
    <table class="details-table">
        <tr><td class="label">Permit Number:</td><td class="value"><strong>${_e(permit_number)}</strong></td></tr>
        <tr><td class="label">Permit Category:</td><td class="value">${_e(permit_type)}</td></tr>
        <tr><td class="label">Permit Date:</td><td class="value">${_e(permit_date)}</td></tr>
        <tr><td class="label">Work Window:</td><td class="value">${_e(work_window)}</td></tr>
        <tr><td class="label">Line / Area:</td><td class="value">${_e(line_name)}</td></tr>
        <tr><td class="label">Location:</td><td class="value">${_e(location)}</td></tr>
        <tr><td class="label">${isHold ? 'Held' : 'Released'} By:</td><td class="value">${_e(actor_name)}</td></tr>
    </table>
    <div class="notes-box"><strong>${isHold ? 'Reason for hold' : 'Release remarks'}:</strong> ${_e(remarks)}</div>
    ${checklist}
    <div style="text-align: center;">
        <a href="${_link(link_tab)}" class="btn">View Permit in Portal</a>
    </div>
    `;
    return _renderBaseEmail(title, `Permit ${_e(permit_number)}`, body, color);
}

// -----------------------------------------------------------------------------
// Exports
// -----------------------------------------------------------------------------
module.exports = {
    sendEmail,
    getApprovalRequestEmailTemplate,
    getStatusUpdateEmailTemplate,
    getContractorVerificationEmailTemplate,
    getContractorBriefEmailTemplate,
    getPtwApprovalRequestEmailTemplate,
    getPtwStatusUpdateEmailTemplate,
    getPtwClosureEmailTemplate,
    getPtwExtensionRequestEmailTemplate,
    getPtwExtensionStatusEmailTemplate,
    getPtwOverdueEmailTemplate,
    getJsaApprovedInfoEmailTemplate,
    getPtwApprovedInfoEmailTemplate,
    getPtwHoldEmailTemplate,
};
