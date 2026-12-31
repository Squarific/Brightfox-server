const router = require('express').Router({ mergeParams: true });
const { validationResult } = require('express-validator');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pluginImages = require('../pluginImages');

const privateKeyPath = path.join(__dirname, '..', '..', 'jwtsignkey.key');
const privateKey = crypto.createSecretKey(fs.readFileSync(privateKeyPath));

const SELECT_QUERY_PREFIX = "SELECT CAST(BIN_TO_UUID(plugins.uuid) AS CHAR) as uuid, CAST(BIN_TO_UUID(plugins.useruuid) AS CHAR) as useruuid, plugins.name, plugins.description, plugins.kind, plugins.category, plugins.tags, plugins.dependencies, plugins.image, plugins.creation, plugins.updatedatetime, (SELECT COUNT(*) FROM `plugin_upvotes` pu WHERE pu.pluginuuid = plugins.uuid) AS upvotes, ";
const SELECT_QUERY_SUFFIX = "FROM `plugins` WHERE plugins.verified = true ORDER BY plugins.name ASC";
const SELECT_QUERY_ANON = SELECT_QUERY_PREFIX + "0 AS upvoted " + SELECT_QUERY_SUFFIX;
const SELECT_QUERY_USER = SELECT_QUERY_PREFIX + "EXISTS(SELECT 1 FROM `plugin_upvotes` pu WHERE pu.pluginuuid = plugins.uuid AND pu.useruuid = UUID_TO_BIN(?)) AS upvoted " + SELECT_QUERY_SUFFIX;
const GENERIC_DB_ERROR = {
    errors: [{
        msg: "Internal database error"
    }]
};

function getOptionalUserUuid(req) {
    const authMatch = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    if (!authMatch) return null;
    try {
        const payload = jwt.verify(authMatch[1], privateKey);
        return payload && typeof payload.uuid === 'string' ? payload.uuid : null;
    } catch (error) {
        return null;
    }
}

module.exports = (database) => {
    router.get('/', [
    ], async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const useruuid = getOptionalUserUuid(req);
        database.query(useruuid ? SELECT_QUERY_USER : SELECT_QUERY_ANON, useruuid ? [useruuid] : [], (err, result) => {
            if (err) {
                console.log("Retrieve plugin database error", err);
                return res.status(504).json(GENERIC_DB_ERROR);
            }

            return res.status(200).json({
                plugins: (result || []).map((plugin) => Object.assign({}, plugin, {
                    image: pluginImages.publicImageUrl(plugin.image),
                    upvotes: Number(plugin.upvotes) || 0,
                    upvoted: !!Number(plugin.upvoted)
                }))
            });
        });
    });

    return router;
};
