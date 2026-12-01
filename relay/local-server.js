/**
 * Local development server for the WeatherKit relay.
 *
 *   WK_PRIVATE_KEY_FILE=~/.weatherkit/AuthKey_XXXXXXXXXX.p8 \
 *   WK_TEAM_ID=... WK_KEY_ID=... WK_SERVICE_ID=... \
 *   node relay/local-server.js
 *
 * Serves the Lambda handler at http://localhost:8787 and allows the
 * dashboard dev server (http://localhost:8080) as an origin.
 */

'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');

const keyFile = (process.env.WK_PRIVATE_KEY_FILE || '').replace(/^~/, os.homedir());
if (!process.env.WK_PRIVATE_KEY && keyFile) {
    process.env.WK_PRIVATE_KEY = fs.readFileSync(keyFile, 'utf8');
}
process.env.ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS || 'http://localhost:8080';

const { handler } = require('./index.js');
const PORT = Number(process.env.PORT) || 8787;

http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const result = await handler({
        requestContext: { http: { method: req.method } },
        headers: req.headers,
        queryStringParameters: Object.fromEntries(url.searchParams)
    });
    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
}).listen(PORT, () => console.log(`WeatherKit relay listening on http://localhost:${PORT}`));
