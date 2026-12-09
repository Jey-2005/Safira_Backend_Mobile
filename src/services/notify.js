// =============================================================================
// notify.js - send queued emails AFTER the response, and only after a commit.
// An email never describes a change that was rolled back, and a slow mail API
// never slows down the app.
// =============================================================================

const { sendEmail } = require('./email/email_service');

/**
 * @param {Array<[string, string, string]>} outbox  [to, subject, html]
 */
function dispatch(outbox) {
    const seen = new Set();
    const jobs = [];
    for (const [to, subject, html] of outbox) {
        const address = String(to || '').trim();
        const key = `${address.toLowerCase()}\u0000${subject}`;
        if (!address || seen.has(key)) continue;
        seen.add(key);
        jobs.push([address, subject, html]);
    }
    if (!jobs.length) return;
    setImmediate(async () => {
        for (const [address, subject, html] of jobs) {
            try {
                const sent = await sendEmail(address, subject, html);
                if (!sent) console.error(`[mail] not sent: "${subject}"`);
            } catch (e) {
                console.error(`[mail] error for "${subject}": ${e.message}`);
            }
        }
    });
}

module.exports = { dispatch };
