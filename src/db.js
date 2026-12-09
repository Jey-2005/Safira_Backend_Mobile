// =============================================================================
// db.js
// PostgreSQL pool shared by every route. Same database (and schema) as the web
// portal. All SQL uses $n parameters; no value is ever concatenated into SQL.
// =============================================================================

const { Pool, types } = require('pg');
const config = require('./config');

// Keep the JSON shapes the web backend returns
types.setTypeParser(20, (v) => Number.parseInt(v, 10)); // bigint (COUNT)
types.setTypeParser(1700, (v) => Number.parseFloat(v)); // numeric
types.setTypeParser(1082, (v) => v); // date -> 'YYYY-MM-DD' (no timezone shift)

const pool = new Pool({
    host: config.db.host,
    database: config.db.database,
    user: config.db.user,
    password: config.db.password,
    port: config.db.port,
    max: config.db.poolMax,
    ssl: config.db.ssl ? { rejectUnauthorized: true } : undefined,
    options: `-c search_path=${config.db.schema}`,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
    application_name: 'jsa-mobile-api',
});
pool.on('error', (e) => console.error(`[db] idle client error: ${e.message}`));

/** Run one statement outside a transaction. */
async function query(text, params = []) {
    return pool.query(text, params);
}
const many = async (text, params) => (await query(text, params)).rows;
const one = async (text, params) => (await query(text, params)).rows[0] ?? null;

/**
 * Run fn(tx) in a transaction. Commits when fn resolves, rolls back when it throws.
 * tx has the same query / many / one helpers.
 */
async function withTx(fn) {
    const client = await pool.connect();
    const tx = {
        query: (text, params = []) => client.query(text, params),
        many: async (text, params = []) => (await client.query(text, params)).rows,
        one: async (text, params = []) => (await client.query(text, params)).rows[0] ?? null,
    };
    let broken = null;
    try {
        await client.query('BEGIN');
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
    } catch (e) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            broken = rollbackError;
        }
        throw e;
    } finally {
        client.release(broken || undefined);
    }
}

module.exports = { pool, query, many, one, withTx };
