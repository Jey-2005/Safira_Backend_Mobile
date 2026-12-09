// =============================================================================
// validate.js - zod schema parsing that turns failures into a 422 HttpError
// =============================================================================

const { z } = require('zod');
const { HttpError } = require('./http');

function parse(schema, input, what = 'request') {
    const result = schema.safeParse(input ?? {});
    if (result.success) return result.data;
    const fields = {};
    for (const issue of result.error.issues) {
        const key = issue.path.join('.') || what;
        if (!fields[key]) fields[key] = issue.message;
    }
    const first = Object.entries(fields)[0];
    throw new HttpError(422, first ? `${first[0]}: ${first[1]}` : `Invalid ${what}`, 'VALIDATION_FAILED', fields);
}

// Reusable field types
const id = z.coerce.number().int().positive();
const trimmed = (max) => z.string().trim().max(max);
const action3 = z.enum(['Approve', 'Reject', 'Hold']);

module.exports = { z, parse, id, trimmed, action3 };
