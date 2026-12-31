const router = require('express').Router({ mergeParams: true });
const { param, validationResult } = require('express-validator');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pluginImages = require('../pluginImages');

const privateKeyPath = path.join(__dirname, '..', '..', 'jwtsignkey.key');
const privateKey = crypto.createSecretKey(fs.readFileSync(privateKeyPath));

const SELECT_QUERY_PLUGIN_PREFIX = "SELECT CAST(BIN_TO_UUID(plugins.uuid) AS CHAR) as uuid, CAST(BIN_TO_UUID(plugins.useruuid) AS CHAR) as useruuid, plugins.name, plugins.description, plugins.kind, plugins.category, plugins.tags, plugins.dependencies, plugins.image, plugins.creation, plugins.updatedatetime, (SELECT COUNT(*) FROM `plugin_upvotes` pu WHERE pu.pluginuuid = plugins.uuid) AS upvotes, ";
const SELECT_QUERY_PLUGIN_SUFFIX = "FROM `plugins` WHERE plugins.uuid = UUID_TO_BIN(?) AND plugins.verified = true; ";
const SELECT_QUERY_PLUGIN_ANON = SELECT_QUERY_PLUGIN_PREFIX + "0 AS upvoted " + SELECT_QUERY_PLUGIN_SUFFIX;
const SELECT_QUERY_PLUGIN_USER = SELECT_QUERY_PLUGIN_PREFIX + "EXISTS(SELECT 1 FROM `plugin_upvotes` pu WHERE pu.pluginuuid = plugins.uuid AND pu.useruuid = UUID_TO_BIN(?)) AS upvoted " + SELECT_QUERY_PLUGIN_SUFFIX;
const SELECT_QUERY_VERSIONS = "SELECT CONCAT(major,'.',minor,'.',patch) AS version, creation, updatedatetime from  `versions` WHERE pluginuuid = UUID_TO_BIN(?) ORDER BY major DESC, minor DESC, patch DESC ;";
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
    router.get('/:uuid', [
        param('uuid').isLength({ min: 36, max: 36 })
    ], async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const useruuid = getOptionalUserUuid(req);
        const selectQuery = (useruuid ? SELECT_QUERY_PLUGIN_USER : SELECT_QUERY_PLUGIN_ANON) + SELECT_QUERY_VERSIONS;
        const queryArgs = useruuid ? [useruuid, req.params.uuid, req.params.uuid] : [req.params.uuid, req.params.uuid];
        database.query(selectQuery, queryArgs, (err, result) => {
            if (err) {
                console.log("Retrieve plugin database error", err, req.params.uuid);
                return res.status(504).json(GENERIC_DB_ERROR);
            }

            let plugin = (result[0] && result[0][0]) || null;
            if (plugin) {
                plugin = Object.assign({}, plugin, {
                    image: pluginImages.publicImageUrl(plugin.image),
                    upvotes: Number(plugin.upvotes) || 0,
                    upvoted: !!Number(plugin.upvoted)
                });
            }
            return res.status(200).json({
                plugin: plugin,
                versions: result[1] || []
            });
        });



    });

    return router;
};
