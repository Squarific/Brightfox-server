const router = require('express').Router({ mergeParams: true });
const { body, validationResult } = require('express-validator');
const { randomUUID } = require('crypto');
const fs = require('fs');
var path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pluginImages = require('../pluginImages');
const writePolicy = require('../writePolicy');

const privateKeyPath = path.join(__dirname, '..', '..', 'jwtsignkey.key');
// jsonwebtoken 9 parses PEM-looking buffers as asymmetric keys even for HS256.
// Keep treating the configured key material as an HMAC secret.
const privateKey = crypto.createSecretKey(fs.readFileSync(privateKeyPath));

const INSERT_QUERY_PLUGIN = "INSERT INTO `plugins` (uuid, useruuid, name, description, kind, category, tags, dependencies, image) VALUES (UUID_TO_BIN(?), UUID_TO_BIN(?), ?, ?, ?, ?, ?, ?, ?)";

function normalizeKind(value) {
    return value === "modpack" ? "modpack" : "mod";
}

function normalizeCategory(value) {
    if (typeof value !== "string") return "general";
    const trimmed = value.trim().slice(0, 64);
    return trimmed || "general";
}

function normalizeTags(value) {
    let list = [];
    if (Array.isArray(value)) list = value;
    else if (typeof value === "string") list = value.split(",");
    else return "";
    const unique = [];
    for (const raw of list) {
        if (typeof raw !== "string") continue;
        const tag = raw.trim().slice(0, 32);
        if (tag && !unique.includes(tag)) unique.push(tag);
    }
    return unique.join(",").slice(0, 512);
}

function normalizeDependencies(value) {
    if (value === undefined || value === null || value === "") return null;
    let list = value;
    if (typeof value === "string") {
        try {
            list = JSON.parse(value);
        } catch (err) {
            list = value.split(",");
        }
    }
    if (!Array.isArray(list)) return null;
    const clean = [];
    for (const item of list) {
        if (typeof item === "string" && item.trim()) {
            clean.push({ uuid: item.trim() });
        } else if (item && typeof item === "object" && typeof item.uuid === "string" && item.uuid.trim()) {
            const entry = { uuid: item.uuid.trim() };
            if (typeof item.version === "string" && item.version.trim()) entry.version = item.version.trim();
            clean.push(entry);
        }
    }
    return clean.length ? JSON.stringify(clean) : null;
}

const GENERIC_DB_ERROR = {
    errors: [{
        msg: "Internal database error"
    }]
};

const JWT_ERROR = {
    errors: [{
        msg: "Jwt decode failed"
    }]
};

module.exports = (database) => {
    router.post('/', [
        body('name').isString().isLength({ min: 3, max: 255 }),
        body('description').isString().isLength({ max: 65535 }),
        body('kind').optional().isString().isLength({ max: 16 }),
        body('category').optional().isString().isLength({ max: 64 }),
        body('bearer').isString(),
    ], async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const pluginuuid = randomUUID();
        let useruuid
        try {
            useruuid = jwt.verify(req.body.bearer, privateKey)
        } catch (error) {
            return res.status(401).json(JWT_ERROR);
        }
        if (!useruuid || typeof useruuid.uuid !== 'string') {
            return res.status(401).json(JWT_ERROR);
        }

        const rate = writePolicy.consume(useruuid.uuid, "pluginCreate");
        if (!rate.allowed) {
            res.setHeader("Retry-After", String(Math.max(1, Math.ceil(rate.retryAfterMs / 1000))));
            return res.status(429).json({ errors: [{ msg: "Too many plugin submissions. Please wait before trying again." }] });
        }

        let parsedImage = null;
        if (req.body.image !== undefined) {
            parsedImage = pluginImages.normalizeImageValue(req.body.image);
            if (parsedImage.error) {
                return res.status(400).json({
                    errors: [{
                        msg: parsedImage.error
                    }]
                });
            }
        }

        function respondQuotaError(err) {
            if (err && err.isQuota) {
                return res.status(413).json({ errors: [{ msg: err.message }] });
            }
            console.log("New plugin quota check error", err, useruuid.uuid);
            return res.status(504).json(GENERIC_DB_ERROR);
        }

        function insertPlugin(imageFilename) {
            database.query(INSERT_QUERY_PLUGIN, [
                pluginuuid,
                useruuid.uuid,
                req.body.name,
                req.body.description,
                normalizeKind(req.body.kind),
                normalizeCategory(req.body.category),
                normalizeTags(req.body.tags),
                normalizeDependencies(req.body.dependencies),
                imageFilename
            ], (err, result) => {
                if (err) {
                    if (imageFilename) pluginImages.deleteImage(imageFilename);
                    console.log("New plugin database error", err, pluginuuid, useruuid.uuid, req.body.name);
                    return res.status(504).json(GENERIC_DB_ERROR);
                }

                res.status(200).json({
                    uuid: pluginuuid,
                    image: pluginImages.publicImageUrl(imageFilename)
                });
            });
        }

        const newImageBytes = parsedImage && !parsedImage.remove ? parsedImage.buffer.length : 0;
        writePolicy.checkPluginCreateQuota(database, useruuid.uuid, newImageBytes, (quotaErr) => {
            if (quotaErr) {
                respondQuotaError(quotaErr);
                return;
            }
            if (parsedImage && !parsedImage.remove) {
                pluginImages.saveImage(pluginuuid, parsedImage, (err, filename) => {
                    if (err) {
                        console.log("New plugin image save error", err, pluginuuid);
                        return res.status(504).json(GENERIC_DB_ERROR);
                    }
                    insertPlugin(filename);
                });
            } else {
                insertPlugin(null);
            }
        });
    });

    return router;
};
