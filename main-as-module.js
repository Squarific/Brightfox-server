module.exports = function (config) {
  const express = require('express')
  const https = require('https')
  const cors = require('cors')
  const path = require('path')
  const fs = require('fs');
  const app = express()
  app.disable('x-powered-by');

  function isAllowedOrigin(origin) {
    if (typeof origin !== "string" || !origin) return false;
    return /^https?:\/\/([a-z0-9-]+\.)*anondraw\.com(?::\d+)?$/i.test(origin) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
  }

  app.use(function (req, res, next) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    next();
  });
  app.use(cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, false);
      callback(null, isAllowedOrigin(origin) ? origin : false);
    },
    methods: ["GET", "POST", "PUT", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 600
  }));
  app.use(function (req, res, next) {
    if (req.headers.origin && !isAllowedOrigin(req.headers.origin)) {
      return res.status(403).json({ errors: [{ msg: "Origin not allowed." }] });
    }
    next();
  });

  const mysql = require('mysql');
  const pool = mysql.createPool({
    connectionLimit: 10,
    host: config.mysql.host,
    user: config.mysql.user,
    password: config.mysql.password,
    database: config.mysql.database,
    multipleStatements: true
  });



  const certPath = fs.existsSync(config.permfolder + '/fullchain.pem')
    ? config.permfolder + '/fullchain.pem'
    : config.permfolder + '/cert.pem';
  const options = {
    key: fs.readFileSync(config.permfolder + '/privkey.pem'),
    cert: fs.readFileSync(certPath),
    ca: fs.readFileSync(config.permfolder + '/chain.pem')
  };

  app.use('/plugins', express.json({ limit: '6mb' }));
  app.use('/versions', express.json({ limit: '3mb' }));

  app.use('/plugins', require('./routes/plugins/_')(pool));
  app.use('/versions', require('./routes/versions/_')(pool));
  app.use('/sources', express.static(path.join(__dirname, 'routes/versions/pluginsources')));
  app.use('/plugin-images', express.static(path.join(__dirname, 'routes/plugin-images')));

  const PORT = config.port;
  https.createServer(options, app).listen(PORT, '0.0.0.0', () => {
    console.log("Listening on " + PORT + "...");
  });
}
