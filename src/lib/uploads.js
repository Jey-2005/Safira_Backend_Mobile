// =============================================================================
// uploads.js - photo uploads (site photo, closure photo)
//
// - Held in memory by multer, capped at MAX_UPLOAD_MB, max 1 file per request.
// - Type is decided by the file's MAGIC BYTES, not by its name or the client's
//   Content-Type, so a renamed script can never be stored as a "photo".
// - Name is generated on the server; the client filename is never used as a path.
// - Written into UPLOAD_DIR (the web backend's uploads folder) and recorded in the
//   database as 'uploads/<name>', the same format the web portal uses.
// =============================================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const { HttpError } = require('./http');

fs.mkdirSync(config.uploadDir, { recursive: true });

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1, fields: 20, fieldSize: 16 * 1024 },
});

/** Express middleware accepting exactly one optional file in `fieldName`. */
const singlePhoto = (fieldName) => (req, res, next) => upload.single(fieldName)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, `Photo is larger than ${config.maxUploadBytes / 1024 / 1024} MB.`));
    if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') return next(new HttpError(422, `Send one photo in the "${fieldName}" field.`));
    return next(new HttpError(400, 'The upload could not be read.'));
});

function detectImageType(buf) {
    if (!buf || buf.length < 12) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
    if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
    return null;
}

/** Check a photo without writing it. Returns its extension. */
function checkPhoto(file) {
    if (!file || !file.buffer || !file.buffer.length) throw new HttpError(422, 'Attach a photo.');
    const ext = detectImageType(file.buffer);
    if (!ext) throw new HttpError(422, 'Only JPG, PNG or WEBP photos are accepted.');
    return ext;
}

const stamp = () => {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
};

/**
 * Write a checked photo. prefix must be server-built (e.g. `site_42_`).
 * @returns {Promise<{dbPath: string, absPath: string}>}
 */
async function savePhoto(file, prefix) {
    const ext = checkPhoto(file);
    if (!/^[a-z0-9_]{0,40}$/.test(prefix)) throw new Error('Invalid upload prefix');
    const name = `${prefix}${stamp()}_${crypto.randomBytes(8).toString('hex')}${ext}`;
    const absPath = path.join(config.uploadDir, name);
    await fs.promises.writeFile(absPath, file.buffer, { flag: 'wx' });
    return { dbPath: `uploads/${name}`, absPath };
}

/** Best-effort removal of a photo that belongs to a failed request. */
async function removePhoto(absPath) {
    if (!absPath) return;
    try {
        await fs.promises.unlink(absPath);
    } catch (e) {
        if (e.code !== 'ENOENT') console.error(`[uploads] could not remove orphan ${absPath}: ${e.message}`);
    }
}

// 'uploads/x.jpg' or 'uploads\\x.jpg' (older Windows rows) -> 'x.jpg'; anything else -> null
const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.(jpe?g|png|webp)$/i;
function fileNameFromDbPath(dbPath) {
    const clean = String(dbPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean.startsWith('uploads/')) return null;
    const name = clean.slice('uploads/'.length);
    return FILE_NAME_RE.test(name) ? name : null;
}

// API path the app loads a photo from (served by routes/files.routes.js with auth)
const photoUrl = (dbPath) => {
    const name = fileNameFromDbPath(dbPath);
    return name ? `/api/v1/files/${encodeURIComponent(name)}` : null;
};

module.exports = { singlePhoto, checkPhoto, savePhoto, removePhoto, fileNameFromDbPath, photoUrl, FILE_NAME_RE };
