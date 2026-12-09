// =============================================================================
// time.js - permit window helpers. Uses the SERVER's local time, the same as the
// web backend; run the process with TZ=Asia/Kolkata (see README).
// =============================================================================

const p2 = (n) => String(n).padStart(2, '0');
const hhmm = (t) => String(t ?? '').slice(0, 5);
const day = (v) => (v ? String(v).slice(0, 10) : '');

function localNow(d = new Date()) {
    const ymd = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    return { date: ymd, time: `${p2(d.getHours())}:${p2(d.getMinutes())}` };
}

// End of a permit as a Date. Night windows (e.g. 18:01 to 05:59) end the next day.
function permitEnd(p) {
    if (!p.permit_date || !p.work_window_end) return null;
    const end = new Date(`${day(p.permit_date)}T${hhmm(p.work_window_end)}:00`);
    if (hhmm(p.work_window_end) < hhmm(p.work_window_start)) end.setDate(end.getDate() + 1);
    return Number.isNaN(end.getTime()) ? null : end;
}

const LIVE_STATUSES = ['Approved', 'Held'];
const isLive = (p) => LIVE_STATUSES.includes(p.status);
const isOverdue = (p, now = new Date()) => isLive(p) && !!permitEnd(p) && permitEnd(p) < now;

// Extension end times offered to the initiator (latest 22:00, same as web)
const MAX_EXTENSION_TIME = '22:00';
const EXTENSION_SLOTS = ['19:00', '20:00', '21:00', '22:00'];
const isNightPermit = (p) => String(p.permit_type || '').toLowerCase().includes('night');
const extensionSlots = (p) => EXTENSION_SLOTS.filter((v) => v > hhmm(p.work_window_end));
const canExtend = (p) => p.status === 'Approved' && !isNightPermit(p)
    && p.extension_status !== 'Pending Extension Approval' && extensionSlots(p).length > 0;

module.exports = {
    hhmm, day, localNow, permitEnd, isLive, isOverdue, LIVE_STATUSES, MAX_EXTENSION_TIME,
    EXTENSION_SLOTS, isNightPermit, extensionSlots, canExtend,
};
