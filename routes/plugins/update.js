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
const UPDATE_QUERY = "UPDATE `plugins` SET name = ?, description = ? WHERE uuid = UUID_TO_BIN(?) AND useruuid = UUID_TO_BIN(?)";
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
        body('description').isString().isLength({ max: 65535 })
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

            database.query(UPDATE_QUERY, [req.body.name, req.body.description, req.params.uuid, useruuid.uuid], (err, result) => {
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
