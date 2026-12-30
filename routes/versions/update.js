const router = require('express').Router({ mergeParams: true });

module.exports = (database) => {
    router.use((req, res) => {
        return res.status(405).json({
            errors: [{
                msg: "Versions are immutable; create a new version instead."
            }]
        });
    });

    return router;
};
