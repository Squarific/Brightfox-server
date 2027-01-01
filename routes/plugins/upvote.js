const router = require('express').Router({ mergeParams: true });
const { body, param, validationResult } = require('express-validator');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const writePolicy = require('../writePolicy');

const privateKeyPath = path.join(__dirname, '..', '..', 'jwtsignkey.key');
// jsonwebtoken 9 parses PEM-looking buffers as asymmetric keys even for HS256.
// Keep treating the configured key material as an HMAC secret.
const privateKey = crypto.createSecretKey(fs.readFileSync(privateKeyPath));

const SELECT_PLUGIN_OWNER_QUERY = "SELECT CAST(BIN_TO_UUID(useruuid) AS CHAR) AS useruuid FROM `plugins` WHERE uuid = UUID_TO_BIN(?) AND verified = true LIMIT 1";
const SELECT_EXISTING_UPVOTE_QUERY = "SELECT 1 FROM `plugin_upvotes` WHERE pluginuuid = UUID_TO_BIN(?) AND useruuid = UUID_TO_BIN(?) LIMIT 1";
const DELETE_UPVOTE_QUERY = "DELETE FROM `plugin_upvotes` WHERE pluginuuid = UUID_TO_BIN(?) AND useruuid = UUID_TO_BIN(?)";
const INSERT_UPVOTE_QUERY = "INSERT INTO `plugin_upvotes` (pluginuuid, useruuid) VALUES (UUID_TO_BIN(?), UUID_TO_BIN(?))";
const COUNT_UPVOTES_QUERY = "SELECT COUNT(*) AS upvotes FROM `plugin_upvotes` WHERE pluginuuid = UUID_TO_BIN(?)";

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
        msg: "Plugin not found"
    }]
};

module.exports = (database) => {
    router.post('/:uuid', [
        param('uuid').isLength({ min: 36, max: 36 }),
        body('bearer').isString()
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

        const upvoteRate = writePolicy.consume(useruuid.uuid, "pluginUpvote");
        if (!upvoteRate.allowed) {
            res.setHeader("Retry-After", String(Math.max(1, Math.ceil(upvoteRate.retryAfterMs / 1000))));
            return res.status(429).json({ errors: [{ msg: "Too many plugin upvotes. Please wait before trying again." }] });
        }

        database.query(SELECT_PLUGIN_OWNER_QUERY, [req.params.uuid], (err, plugins) => {
            if (err) {
                console.log("Upvote plugin lookup database error", err, req.params.uuid);
                return res.status(504).json(GENERIC_DB_ERROR);
            }
            const plugin = plugins && plugins[0];
            if (!plugin) {
                return res.status(404).json(PLUGIN_NOT_FOUND_ERROR);
            }
            if (plugin.useruuid === useruuid.uuid) {
                return res.status(400).json({
                    errors: [{
                        msg: "You cannot upvote your own mod."
                    }]
                });
            }

            database.query(SELECT_EXISTING_UPVOTE_QUERY, [req.params.uuid, useruuid.uuid], (err, existing) => {
                if (err) {
                    console.log("Upvote lookup database error", err, req.params.uuid, useruuid.uuid);
                    return res.status(504).json(GENERIC_DB_ERROR);
                }

                const currentlyUpvoted = !!(existing && existing.length);
                const mutationQuery = currentlyUpvoted ? DELETE_UPVOTE_QUERY : INSERT_UPVOTE_QUERY;
                database.query(mutationQuery, [req.params.uuid, useruuid.uuid], (err) => {
                    if (err) {
                        console.log("Upvote mutation database error", err, req.params.uuid, useruuid.uuid);
                        return res.status(504).json(GENERIC_DB_ERROR);
                    }

                    database.query(COUNT_UPVOTES_QUERY, [req.params.uuid], (err, counts) => {
                        if (err) {
                            console.log("Upvote count database error", err, req.params.uuid);
                            return res.status(504).json(GENERIC_DB_ERROR);
                        }
                        return res.status(200).json({
                            upvoted: !currentlyUpvoted,
                            upvotes: Number(counts && counts[0] && counts[0].upvotes) || 0
                        });
                    });
                });
            });
        });
    });

    return router;
};
