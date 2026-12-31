const router = require('express').Router({ mergeParams: true });
const { body, param, validationResult } = require('express-validator');
const fs = require('fs');
var path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const privateKeyPath = path.join(__dirname, '..', '..', 'jwtsignkey.key');
// jsonwebtoken 9 parses PEM-looking buffers as asymmetric keys even for HS256.
// Keep treating the configured key material as an HMAC secret.
const privateKey = crypto.createSecretKey(fs.readFileSync(privateKeyPath));

const SELECT_OWNED_PLUGIN_QUERY = "SELECT uuid FROM `plugins` WHERE uuid = UUID_TO_BIN(?) AND useruuid = UUID_TO_BIN(?) LIMIT 1";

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

const PLUGIN_NOT_FOUND_ERROR = {
    errors: [{
        msg: "Plugin not found or not plugin owner"
    }]
};

module.exports = (database) => {
    router.put('/:uuid', [
        param('uuid').isLength({ min: 36, max: 36 }),
        body('name').isString().isLength({ min: 3, max: 255 }),
        body('bearer').isString(),
        body('description').isString().isLength({ max: 65535 }),
        body('kind').optional().isString().isLength({ max: 16 }),
        body('category').optional().isString().isLength({ max: 64 })
    ], async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        let useruuid;
        try {
            useruuid = jwt.verify(req.body.bearer, privateKey);
        } catch (error) {
            return res.status(401).json(JWT_ERROR);
        }

        if (!useruuid || typeof useruuid.uuid !== 'string') {
            return res.status(401).json(JWT_ERROR);
        }

        database.query(SELECT_OWNED_PLUGIN_QUERY, [req.params.uuid, useruuid.uuid], (err, owned) => {
            if (err) {
                console.log("Find plugin database error", err, req.params.uuid, useruuid.uuid);
                return res.status(504).json(GENERIC_DB_ERROR);
            }
            if (!owned || owned.length === 0) {
                return res.status(400).json(PLUGIN_NOT_FOUND_ERROR);
            }

            const updates = ["name = ?", "description = ?"];
            const values = [req.body.name, req.body.description];
            if (req.body.kind !== undefined) {
                updates.push("kind = ?");
                values.push(normalizeKind(req.body.kind));
            }
            if (req.body.category !== undefined) {
                updates.push("category = ?");
                values.push(normalizeCategory(req.body.category));
            }
            if (req.body.tags !== undefined) {
                updates.push("tags = ?");
                values.push(normalizeTags(req.body.tags));
            }
            if (req.body.dependencies !== undefined) {
                updates.push("dependencies = ?");
                values.push(normalizeDependencies(req.body.dependencies) || "[]");
            }
            const updateQuery = "UPDATE `plugins` SET " + updates.join(", ") + " WHERE uuid = UUID_TO_BIN(?) AND useruuid = UUID_TO_BIN(?)";
            values.push(req.params.uuid, useruuid.uuid);

            database.query(updateQuery, values, (err, result) => {
                if (err) {
                    console.log("Update plugin database error", err, req.body.name, req.body.description, req.params.uuid, useruuid.uuid);
                    return res.status(504).json(GENERIC_DB_ERROR);
                }

                return res.status(200).json({
                    msg: "success",
                });
            });
        });
    });

    return router;
};
