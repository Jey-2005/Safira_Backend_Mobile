// =============================================================================
// http.js - error type and the standard response envelope
//   success: { success: true,  message, data }
//   failure: { success: false, message, error }
// =============================================================================

class HttpError extends Error {
    /**
     * @param {number} status  HTTP status code
     * @param {string} message Safe, user-facing message
     * @param {string} [error] Short machine-readable reason (e.g. 'VALIDATION_FAILED')
     * @param {object} [details] Optional field-level details (validation only)
     */
    constructor(status, message, error = undefined, details = undefined) {
        super(message);
        this.status = status;
        this.error = error || HttpError.codeFor(status);
        this.details = details;
    }

    static codeFor(status) {
        return {
            400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT',
            413: 'PAYLOAD_TOO_LARGE', 422: 'VALIDATION_FAILED', 429: 'TOO_MANY_REQUESTS', 503: 'SERVICE_UNAVAILABLE',
        }[status] || 'ERROR';
    }
}

const ok = (res, data = null, message = 'OK', status = 200) => res.status(status).json({ success: true, message, data });

module.exports = { HttpError, ok };
