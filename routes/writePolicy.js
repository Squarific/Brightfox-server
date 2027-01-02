"use strict";

const fs = require("fs");
const path = require("path");
const pluginImages = require("./pluginImages.js");

const PLUGIN_SOURCES_DIR = path.join(__dirname, "versions", "pluginsources");
const CANONICAL_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizePluginUuid(value) {
    if (typeof value !== "string" || !CANONICAL_UUID_PATTERN.test(value)) return null;
    return value.toLowerCase();
}

const LIMITS = {
    maxPluginsPerUser: 50,
    maxVersionsPerPlugin: 50,
    maxImageBytesPerUser: 25 * 1024 * 1024,
    maxSourceBytesPerUser: 25 * 1024 * 1024,
    maxSourceBytesPerVersion: 2 * 1024 * 1024,
    pluginCreate: { max: 10, windowMs: 60 * 60 * 1000 },
    pluginUpdate: { max: 120, windowMs: 60 * 60 * 1000 },
    pluginUpvote: { max: 120, windowMs: 60 * 60 * 1000 },
    imageUpdate: { max: 30, windowMs: 60 * 60 * 1000 },
    versionCreate: { max: 30, windowMs: 60 * 60 * 1000 }
};

const SELECT_USER_PLUGIN_COUNT = "SELECT COUNT(*) AS count FROM `plugins` WHERE useruuid = UUID_TO_BIN(?)";
const SELECT_USER_PLUGIN_IMAGES = "SELECT image FROM `plugins` WHERE useruuid = UUID_TO_BIN(?) AND image IS NOT NULL";
const SELECT_USER_PLUGIN_UUIDS = "SELECT CAST(BIN_TO_UUID(uuid) AS CHAR) AS uuid FROM `plugins` WHERE useruuid = UUID_TO_BIN(?)";
const SELECT_PLUGIN_VERSION_COUNT = "SELECT COUNT(*) AS count FROM `versions` WHERE pluginuuid = UUID_TO_BIN(?)";

const buckets = new Map();
const MAX_BUCKETS = 10000;

function quotaError(message) {
    const error = new Error(message);
    error.isQuota = true;
    return error;
}

function cleanupBuckets(now) {
    for (const [key, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(key);
    }
    if (buckets.size <= MAX_BUCKETS) return;
    const excess = buckets.size - MAX_BUCKETS;
    let removed = 0;
    for (const key of buckets.keys()) {
        buckets.delete(key);
        removed++;
        if (removed >= excess) break;
    }
}

function consume(userUuid, action, now) {
    const rule = LIMITS[action];
    if (!rule) return { allowed: true, retryAfterMs: 0 };
    if (typeof now !== "number" || !isFinite(now)) now = Date.now();
    if (buckets.size > MAX_BUCKETS) cleanupBuckets(now);
    const key = String(userUuid) + ":" + action;
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
        bucket = { count: 1, resetAt: now + rule.windowMs };
        buckets.set(key, bucket);
        return { allowed: true, retryAfterMs: 0 };
    }
    if (bucket.count >= rule.max) {
        return { allowed: false, retryAfterMs: Math.max(1, bucket.resetAt - now) };
    }
    bucket.count++;
    return { allowed: true, retryAfterMs: 0 };
}

function resetLimits() {
    buckets.clear();
}

function checkImageQuota(database, userUuid, newImageBytes, callback) {
    database.query(SELECT_USER_PLUGIN_UUIDS, [userUuid], function (err, rows) {
        if (err) return callback(err);
        const prefixes = (rows || []).map(function (row) {
            return String(row && row.uuid || "").toLowerCase() + "-";
        }).filter(function (prefix) { return prefix.length > 1; });
        fs.readdir(pluginImages.IMAGE_DIR, function (readErr, files) {
            if (readErr && readErr.code !== "ENOENT") return callback(readErr);
            const relevant = (files || []).filter(function (file) {
                const lower = String(file).toLowerCase();
                return prefixes.some(function (prefix) { return lower.indexOf(prefix) === 0; });
            });
            let remaining = relevant.length;
            let total = Math.max(0, Number(newImageBytes) || 0);
            let finished = false;
            function finish() {
                if (finished) return;
                finished = true;
                if (total > LIMITS.maxImageBytesPerUser) {
                    callback(quotaError("Account image storage quota exceeded."));
                    return;
                }
                callback(null);
            }
            if (!remaining) {
                finish();
                return;
            }
            relevant.forEach(function (file) {
                fs.stat(path.join(pluginImages.IMAGE_DIR, path.basename(String(file))), function (statErr, stats) {
                    if (!statErr && stats && stats.isFile()) total += stats.size;
                    remaining--;
                    if (remaining === 0) finish();
                });
            });
        });
    });
}

function checkPluginCreateQuota(database, userUuid, newImageBytes, callback) {
    database.query(SELECT_USER_PLUGIN_COUNT, [userUuid], function (err, rows) {
        if (err) return callback(err);
        const count = Number(rows && rows[0] && rows[0].count) || 0;
        if (count >= LIMITS.maxPluginsPerUser) {
            callback(quotaError("Plugin limit reached for this account."));
            return;
        }
        checkImageQuota(database, userUuid, newImageBytes, callback);
    });
}

function checkSourceQuota(database, userUuid, newSourceBytes, callback) {
    database.query(SELECT_USER_PLUGIN_UUIDS, [userUuid], function (err, rows) {
        if (err) return callback(err);
        const prefixes = (rows || []).map(function (row) {
            return String(row && row.uuid || "").toLowerCase() + "v";
        }).filter(function (prefix) { return prefix.length > 1; });
        fs.readdir(PLUGIN_SOURCES_DIR, function (readErr, files) {
            if (readErr && readErr.code !== "ENOENT") return callback(readErr);
            const relevant = (files || []).filter(function (file) {
                const lower = String(file).toLowerCase();
                return prefixes.some(function (prefix) { return lower.indexOf(prefix) === 0; });
            });
            let remaining = relevant.length;
            let total = Math.max(0, Number(newSourceBytes) || 0);
            let finished = false;
            function finish() {
                if (finished) return;
                finished = true;
                if (total > LIMITS.maxSourceBytesPerUser) {
                    callback(quotaError("Account source storage quota exceeded."));
                    return;
                }
                callback(null);
            }
            if (!remaining) {
                finish();
                return;
            }
            relevant.forEach(function (file) {
                fs.stat(path.join(PLUGIN_SOURCES_DIR, file), function (statErr, stats) {
                    if (!statErr && stats && stats.isFile()) total += stats.size;
                    remaining--;
                    if (remaining === 0) finish();
                });
            });
        });
    });
}

function checkVersionCreateQuota(database, userUuid, pluginUuid, newSourceBytes, callback) {
    database.query(SELECT_PLUGIN_VERSION_COUNT, [pluginUuid], function (err, rows) {
        if (err) return callback(err);
        const count = Number(rows && rows[0] && rows[0].count) || 0;
        if (count >= LIMITS.maxVersionsPerPlugin) {
            callback(quotaError("Version limit reached for this plugin."));
            return;
        }
        checkSourceQuota(database, userUuid, newSourceBytes, callback);
    });
}

module.exports = {
    LIMITS: LIMITS,
    PLUGIN_SOURCES_DIR: PLUGIN_SOURCES_DIR,
    CANONICAL_UUID_PATTERN: CANONICAL_UUID_PATTERN,
    normalizePluginUuid: normalizePluginUuid,
    consume: consume,
    resetLimits: resetLimits,
    checkImageQuota: checkImageQuota,
    checkPluginCreateQuota: checkPluginCreateQuota,
    checkSourceQuota: checkSourceQuota,
    checkVersionCreateQuota: checkVersionCreateQuota
};
