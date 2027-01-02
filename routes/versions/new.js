const router = require('express').Router({ mergeParams: true });
const { body, param, validationResult } = require('express-validator');
const fs = require('fs');
var path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const writePolicy = require('../writePolicy');

const privateKeyPath = path.join(__dirname, '..', '..', 'jwtsignkey.key');
// jsonwebtoken 9 parses PEM-looking buffers as asymmetric keys even for HS256.
// Keep treating the configured key material as an HMAC secret.
const privateKey = crypto.createSecretKey(fs.readFileSync(privateKeyPath));

const SELECT_PLUGINUUID = `SELECT BIN_TO_UUID(useruuid) as useruuid FROM plugins WHERE uuid = UUID_TO_BIN(?); `;

const SELECT_QUERY_LATEST_VERSION = `
    SELECT major, minor, patch FROM versions
    WHERE pluginuuid = UUID_TO_BIN(?)
    ORDER BY major DESC, minor DESC, patch DESC 
    LIMIT 1
    ; `;
const INSERT_QUERY = "INSERT INTO `versions` (pluginuuid, major, minor, patch, releasenotes) VALUES (UUID_TO_BIN(?), ?, ?, ?, ?)";
const DELETE_VERSION_QUERY = "DELETE FROM `versions` WHERE pluginuuid = UUID_TO_BIN(?) AND major = ? AND minor = ? AND patch = ?";

const GENERIC_DB_ERROR = {
    errors: [{
        msg: "Internal database error"
    }]
};

const GENERIC_FILE_ERROR = {
    errors: [{
        msg: "Internal file error"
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
    router.post('/:pluginuuid', [
        param('pluginuuid').isLength({ min: 36, max: 36 }).matches(writePolicy.CANONICAL_UUID_PATTERN),
        body('releasenotes').isString(),
        body('source').isString().isLength({ max: writePolicy.LIMITS.maxSourceBytesPerVersion }),
        body('bearer').isString(),
        body('changetype').isIn(['major', 'minor', 'patch'])
    ], async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        let useruuid
        try {
            useruuid = jwt.verify(req.body.bearer, privateKey)
        } catch (error) {
            return res.status(401).json(JWT_ERROR);
        }
        if (!useruuid || typeof useruuid.uuid !== 'string') {
            return res.status(401).json(JWT_ERROR);
        }
        const pluginUuid = writePolicy.normalizePluginUuid(req.params.pluginuuid);
        if (!pluginUuid) {
            return res.status(400).json({ errors: [{ msg: "Invalid plugin UUID" }] });
        }

        const versionRate = writePolicy.consume(useruuid.uuid, "versionCreate");
        if (!versionRate.allowed) {
            res.setHeader("Retry-After", String(Math.max(1, Math.ceil(versionRate.retryAfterMs / 1000))));
            return res.status(429).json({ errors: [{ msg: "Too many version submissions. Please wait before trying again." }] });
        }

        database.query(SELECT_PLUGINUUID + SELECT_QUERY_LATEST_VERSION, [pluginUuid, pluginUuid], (err, result) => {
            if (err) {
                console.log("Find pluginversion database error", err, pluginUuid);
                return res.status(504).json(GENERIC_DB_ERROR);
            }

            if (!result || !result[0] || !result[0][0] || result[0][0].useruuid != useruuid.uuid) {
                return res.status(400).json(PLUGIN_NOT_FOUND_ERROR);
            }
            
            const dbVersion = result[1] && result[1][0];
            const VERSION_ZERO = { major: 0, minor: 0, patch: 0 };
            const newVersion = calculateNextVersion(dbVersion || VERSION_ZERO, req.body.changetype);

            if (newVersion.major > 255 || newVersion.minor > 255 || newVersion.patch > 255) {
                return res.status(400).json({
                    errors: [{
                        msg: "Version components cannot exceed 255"
                    }]
                });
            }

            writePolicy.checkVersionCreateQuota(
                database,
                useruuid.uuid,
                pluginUuid,
                Buffer.byteLength(req.body.source || ""),
                (quotaErr) => {
                    if (quotaErr) {
                        if (quotaErr.isQuota) {
                            return res.status(413).json({ errors: [{ msg: quotaErr.message }] });
                        }
                        console.log("Version quota check database error", quotaErr, useruuid.uuid, pluginUuid);
                        return res.status(504).json(GENERIC_DB_ERROR);
                    }
                    addNewVerwion(newVersion);
                }
            );
        })

        function addNewVerwion(newVersion) {
            database.query(INSERT_QUERY, [pluginUuid, newVersion.major, newVersion.minor, newVersion.patch, req.body.releasenotes], (err, result) => {
                if (err) {
                    console.log("New plugin database error", err, pluginUuid);
                    return res.status(504).json(GENERIC_DB_ERROR);
                }

                fs.writeFile(path.join(__dirname, 'pluginsources', pluginUuid + 'v' + newVersion.major + '.' + newVersion.minor + '.' + newVersion.patch + '.js'), req.body.source, err => {
                    if (err) {
                        console.log("New plugin file error", err, pluginUuid);
                        database.query(DELETE_VERSION_QUERY, [pluginUuid, newVersion.major, newVersion.minor, newVersion.patch], function (deleteErr) {
                            if (deleteErr) {
                                console.log("New plugin rollback error", deleteErr, pluginUuid);
                            }
                            return res.status(504).json(GENERIC_FILE_ERROR);
                        });
                        return;
                    }

                    return res.status(200).json({
                        newversion: `${newVersion.major}.${newVersion.minor}.${newVersion.patch}`
                    });
                });
            });
        }

        function calculateNextVersion(versionData, changetype) {
            // TODO trow error if versions < 255
            let { major, minor, patch } = { ...versionData }
            switch (changetype) {
                case "major":
                    major++
                    minor = 0
                    patch = 0
                    break;
                case "minor":
                    minor++
                    patch = 0
                    break;
                case "patch":
                    patch++
                    break;
            }
            return { major, minor, patch };

        }
    });

    return router;
};
