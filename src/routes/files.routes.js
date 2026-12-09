// =============================================================================
// files.routes.js  ->  /api/v1/files/:name
// Serves a permit photo to a signed-in user who may view the permit it belongs to.
// (The web backend serves /uploads to anyone; the mobile API does not.)
// =============================================================================

const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('../db');
const config = require('../config');
const { HttpError } = require('../lib/http');
const { FILE_NAME_RE } = require('../lib/uploads');
const { assertCanView } = require('../services/access');

const router = express.Router();
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

router.get('/:name', async (req, res) => {
    const name = String(req.params.name || '');
    if (!FILE_NAME_RE.test(name)) throw new HttpError(404, 'Not found.');

    // Which permit owns this file? Rows saved on Windows may use a backslash.
    const candidates = [`uploads/${name}`, `uploads\\${name}`];
    const owner = await db.one(`
        SELECT p.id, p.plant_id, p.company_id, p.initiator_id,
               (EXISTS (SELECT 1 FROM ptw_approval a WHERE a.ptw_id = p.id AND a.approver_id = ANY($2::int[]))
                OR EXISTS (SELECT 1 FROM ptw_extension_approval e WHERE e.ptw_id = p.id AND e.approver_id = ANY($2::int[]))) AS on_route
        FROM ptw_document p
        WHERE p.site_photo_path = ANY($1::text[]) OR p.closure_photo_path = ANY($1::text[])
           OR p.ptw_data->>'lotoPhotoPath' = ANY($1::text[]) OR p.ptw_data->>'tbtPhotoPath' = ANY($1::text[])
        LIMIT 1`, [candidates, req.person.ids]);
    assertCanView(req.person, owner, owner?.on_route);

    const abs = path.join(config.uploadDir, path.basename(name));
    if (!abs.startsWith(config.uploadDir + path.sep)) throw new HttpError(404, 'Not found.');
    try {
        await fs.promises.access(abs, fs.constants.R_OK);
    } catch {
        throw new HttpError(404, 'The photo file is missing on the server.');
    }
    res.set('Content-Type', MIME[path.extname(name).toLowerCase()] || 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.sendFile(abs);
});

module.exports = router;
