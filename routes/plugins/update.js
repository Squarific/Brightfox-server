const router = require('express').Router({ mergeParams: true });
const { body, param, validationResult } = require('express-validator');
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

const SELECT_OWNED_PLUGIN_QUERY = "SELECT uuid, image FROM `plugins` WHERE uuid = UUID_TO_BIN(?) AND useruuid = UUID_TO_BIN(?) LIMIT 1";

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
        param('uuid').isLength({ min: 36, max: 36 }).matches(writePolicy.CANONICAL_UUID_PATTERN),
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
        const pluginUuid = writePolicy.normalizePluginUuid(req.params.uuid);
        if (!pluginUuid) {
            return res.status(400).json({ errors: [{ msg: "Invalid plugin UUID" }] });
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

        const updateRate = writePolicy.consume(useruuid.uuid, "pluginUpdate");
        if (!updateRate.allowed) {
            res.setHeader("Retry-After", String(Math.max(1, Math.ceil(updateRate.retryAfterMs / 1000))));
            return res.status(429).json({ errors: [{ msg: "Too many plugin updates. Please wait before trying again." }] });
        }
        if (parsedImage) {
            const imageRate = writePolicy.consume(useruuid.uuid, "imageUpdate");
            if (!imageRate.allowed) {
                res.setHeader("Retry-After", String(Math.max(1, Math.ceil(imageRate.retryAfterMs / 1000))));
                return res.status(429).json({ errors: [{ msg: "Too many plugin image updates. Please wait before trying again." }] });
            }
        }

        database.query(SELECT_OWNED_PLUGIN_QUERY, [pluginUuid, useruuid.uuid], (err, owned) => {
            if (err) {
                console.log("Find plugin database error", err, pluginUuid, useruuid.uuid);
                return res.status(504).json(GENERIC_DB_ERROR);
            }
            if (!owned || owned.length === 0) {
                return res.status(400).json(PLUGIN_NOT_FOUND_ERROR);
            }

            const oldImage = owned[0].image || null;

            function performUpdate(newImage, includeImageColumn) {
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
                if (includeImageColumn) {
                    updates.push("image = ?");
                    values.push(newImage);
                }
                const updateQuery = "UPDATE `plugins` SET " + updates.join(", ") + " WHERE uuid = UUID_TO_BIN(?) AND useruuid = UUID_TO_BIN(?)";
                values.push(pluginUuid, useruuid.uuid);

                database.query(updateQuery, values, (err, result) => {
                    if (err) {
                        if (includeImageColumn && newImage && newImage !== oldImage) {
                            pluginImages.deleteImage(newImage);
                        }
                        console.log("Update plugin database error", err, req.body.name, req.body.description, pluginUuid, useruuid.uuid);
                        return res.status(504).json(GENERIC_DB_ERROR);
                    }

                    if (includeImageColumn && oldImage && oldImage !== newImage) {
                        pluginImages.deleteImage(oldImage);
                    }
                    return res.status(200).json({
                        msg: "success",
                        image: pluginImages.publicImageUrl(includeImageColumn ? newImage : oldImage)
                    });
                });
            }

            if (parsedImage && !parsedImage.remove) {
                writePolicy.checkImageQuota(database, useruuid.uuid, parsedImage.buffer.length, (quotaErr) => {
                    if (quotaErr) {
                        if (quotaErr.isQuota) {
                            return res.status(413).json({ errors: [{ msg: quotaErr.message }] });
                        }
                        console.log("Update plugin image quota check error", quotaErr, useruuid.uuid);
                        return res.status(504).json(GENERIC_DB_ERROR);
                    }
                    pluginImages.saveImage(pluginUuid, parsedImage, (err, filename) => {
                        if (err) {
                            console.log("Update plugin image save error", err, pluginUuid);
                            return res.status(504).json(GENERIC_DB_ERROR);
                        }
                        performUpdate(filename, true);
                    });
                });
            } else if (parsedImage && parsedImage.remove) {
                performUpdate(null, true);
            } else {
                performUpdate(oldImage, false);
            }
        });
    });

    return router;
};
