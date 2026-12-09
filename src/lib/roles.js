// =============================================================================
// roles.js - role names and what each role can do in the MOBILE app.
// Role values are the same strings stored in jsa_user.role by the web portal.
// =============================================================================

const ROLES = Object.freeze({
    ADMIN: 'admin',
    COMPANY_ADMIN: 'company_admin',
    LOCATION_ADMIN: 'location_admin',
    INITIATOR: 'jsa_initiator',
    LVL1: 'lvl1_approver',
    LVL2: 'lvl2_approver',
    LVL3: 'lvl3_approver',
    PLANT_HEAD: 'ph_approver',
    HR: 'hr_approver',
});

// Plant notify-only accounts: they receive emails, they never sign in (same rule as web)
const NOTIFY_ONLY_ROLES = ['security_admin', 'hr_head'];

// Highest first: decides the "primary" role shown in the profile
const ROLE_PRIORITY = [
    ROLES.ADMIN, ROLES.COMPANY_ADMIN, ROLES.LOCATION_ADMIN, ROLES.PLANT_HEAD, ROLES.HR,
    ROLES.LVL3, ROLES.LVL2, ROLES.LVL1, ROLES.INITIATOR,
];

const ROLE_LABELS = {
    admin: 'System Admin',
    company_admin: 'Company Admin',
    location_admin: 'Location Admin',
    jsa_initiator: 'JSA Initiator',
    lvl1_approver: 'Level 1 Approver',
    lvl2_approver: 'Level 2 Approver',
    lvl3_approver: 'Level 3 Approver',
    ph_approver: 'Plant Head',
    hr_approver: 'HR Approver',
};

const DASHBOARD_ROLES = [ROLES.ADMIN, ROLES.COMPANY_ADMIN, ROLES.LOCATION_ADMIN];
// Approve JSAs and permits (same as the web APPROVER_ROLES)
const DOC_APPROVER_ROLES = [ROLES.LVL1, ROLES.LVL2, ROLES.LVL3, ROLES.PLANT_HEAD, ROLES.LOCATION_ADMIN];
// Extension routes also include the HR approver
const EXT_APPROVER_ROLES = [...DOC_APPROVER_ROLES, ROLES.HR];
// Level 1 / 2 / 3 on one route must be different people
const DISTINCT_LEVEL_ROLES = [ROLES.LVL1, ROLES.LVL2, ROLES.LVL3];

/**
 * Capabilities the app uses to build its tabs. Computed from EVERY active role the
 * person holds (one jsa_user row per role), not only the primary one.
 */
function capabilitiesFor(roles) {
    const has = (list) => list.some((r) => roles.includes(r));
    const approvalTypes = [];
    if (has(DOC_APPROVER_ROLES)) approvalTypes.push('jsa', 'ptw');
    if (has(EXT_APPROVER_ROLES)) approvalTypes.push('ext');
    if (roles.includes(ROLES.LOCATION_ADMIN)) approvalTypes.push('live');

    const tabs = [];
    if (has(DASHBOARD_ROLES)) tabs.push('dashboard');
    if (approvalTypes.length) tabs.push('approvals');
    if (roles.includes(ROLES.INITIATOR)) tabs.push('jsas', 'permits');
    tabs.push('profile');
    return { tabs, approvalTypes };
}

module.exports = {
    ROLES, NOTIFY_ONLY_ROLES, ROLE_PRIORITY, ROLE_LABELS, DASHBOARD_ROLES, DOC_APPROVER_ROLES,
    EXT_APPROVER_ROLES, DISTINCT_LEVEL_ROLES, capabilitiesFor,
};
