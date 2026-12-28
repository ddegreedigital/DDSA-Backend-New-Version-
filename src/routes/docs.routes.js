// Serves the generated OpenAPI spec and an interactive Swagger UI. The spec is
// read from disk per request (regenerate with `npm run docs`). Public — the
// spec is a map of endpoints, not data; every endpoint still enforces its auth.
const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();
const SPEC = path.join(__dirname, '..', '..', 'docs', 'openapi.json');

router.get('/openapi.json', (req, res) => {
  if (!fs.existsSync(SPEC)) return res.status(404).json({ error: 'spec not generated; run `npm run docs`' });
  res.type('application/json').send(fs.readFileSync(SPEC, 'utf8'));
});

// The drop-in client, served so the console (and any same-origin page) can load it.
router.get('/ddsa-client.js', (req, res) => {
  res.type('application/javascript').send(fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'ddsa-client.js'), 'utf8'));
});

// A no-build operations console (login + live panels) for reps and demos.
router.get('/console', (req, res) => {
  res.type('html').send(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'console.html'), 'utf8'));
});

router.get('/docs', (req, res) => {
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8">
<title>DDSA API</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui.min.css">
</head><body><div id="ui"></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui-bundle.min.js"></script>
<script>window.onload=function(){SwaggerUIBundle({url:'/openapi.json',dom_id:'#ui'});};</script>
</body></html>`);
});

module.exports = router;
