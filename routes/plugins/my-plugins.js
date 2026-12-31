const router = require('express').Router({ mergeParams: true });
const { validationResult } = require('express-validator');
const fs = require('fs');
var path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const privateKeyPath = path.join(__dirname, '..', '..', 'jwtsignkey.key');
// jsonwebtoken 9 parses PEM-looking buffers as asymmetric keys even for HS256.
// Keep treating the configured key material as an HMAC secret.
const privateKey = crypto.createSecretKey(fs.readFileSync(privateKeyPath));

const SELECT_QUERY = "SELECT CAST(BIN_TO_UUID(uuid) AS CHAR) as uuid, CAST(BIN_TO_UUID(useruuid) AS CHAR) as useruuid, name, description, kind, category, tags, dependencies, verified, creation, updatedatetime from  `plugins` WHERE useruuid = UUID_TO_BIN(?) ORDER BY updatedatetime DESC";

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
    router.get('/', async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const authMatch = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
        if (!authMatch) {
            return res.status(401).json(JWT_ERROR);
        }

        let useruuid
        try {
            useruuid = jwt.verify(authMatch[1], privateKey)
        } catch (error) {
            return res.status(401).json(JWT_ERROR);
        }

        if (!useruuid || typeof useruuid.uuid !== 'string') {
            return res.status(401).json(JWT_ERROR);
        }

        database.query(SELECT_QUERY, [useruuid.uuid], (err, result) => {
            if (err) {
                console.log("Retrieve plugin database error", err);
                return res.status(504).json(GENERIC_DB_ERROR);
            }

            return res.status(200).json({
                plugins: result.map((pl) => { return {
                    uuid: pl.uuid.toString(),
                    useruuid: pl.useruuid.toString(),
                    name: pl.name,
                    description: pl.description,
                    kind: pl.kind,
                    category: pl.category,
                    tags: pl.tags,
                    dependencies: pl.dependencies,
                    verified: !!pl.verified,
                    creation: pl.creation,
                    updatedatetime: pl.updatedatetime
                }})
            });
        });
    });

    return router;
};
