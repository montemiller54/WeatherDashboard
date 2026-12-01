/**
 * WeatherKit relay — AWS Lambda (Node.js 22, function URL).
 *
 * Signs WeatherKit REST requests with the private key (kept server-side) and
 * returns dashboard-ready data in US units. No npm dependencies; the AWS SDK
 * used for SSM is bundled with the Lambda runtime.
 *
 * GET ?lat=41.47&lon=-94.02&tz=America/Chicago&include=forecast|current|all&day=YYYY-MM-DD
 *   day (optional): local date the hourly window starts on; must be within a day of today
 *
 * Environment:
 *   WK_TEAM_ID, WK_KEY_ID, WK_SERVICE_ID   Apple Developer identifiers
 *   WK_PRIVATE_KEY_PARAM                   SSM SecureString name holding the .p8 contents
 *   WK_PRIVATE_KEY                         (local testing only) .p8 contents directly
 *   ALLOWED_ORIGINS                        comma-separated list, e.g. https://main.xxxx.amplifyapp.com,http://localhost:8080
 */

'use strict';

const crypto = require('crypto');

const WK_HOST = 'https://weatherkit.apple.com';
const FORECAST_HOURS = 192;   // 8 days of hourly data starting at local midnight
const FORECAST_DAYS = 8;      // matches the 8-day chart
const TOKEN_LIFETIME_S = 30 * 60;

let cachedKey = null;
let cachedToken = null;       // { value, exp }
let cachedAttribution = null;

/* ── Auth ─────────────────────────────────────────────────────────── */

async function getPrivateKey() {
    if (cachedKey) return cachedKey;
    if (process.env.WK_PRIVATE_KEY) {
        cachedKey = process.env.WK_PRIVATE_KEY;
        return cachedKey;
    }
    const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
    const out = await new SSMClient({}).send(new GetParameterCommand({
        Name: process.env.WK_PRIVATE_KEY_PARAM,
        WithDecryption: true
    }));
    cachedKey = out.Parameter.Value;
    return cachedKey;
}

const b64url = (data) => Buffer.from(data).toString('base64url');

function makeToken(privateKey, { teamId, keyId, serviceId }, nowS = Math.floor(Date.now() / 1000)) {
    const header = { alg: 'ES256', kid: keyId, id: `${teamId}.${serviceId}` };
    const payload = { iss: teamId, iat: nowS, exp: nowS + TOKEN_LIFETIME_S, sub: serviceId };
    const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const sig = crypto.sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return `${input}.${b64url(sig)}`;
}

async function getToken() {
    const nowS = Math.floor(Date.now() / 1000);
    if (cachedToken && cachedToken.exp - nowS > 300) return cachedToken.value;
    const value = makeToken(await getPrivateKey(), {
        teamId: process.env.WK_TEAM_ID,
        keyId: process.env.WK_KEY_ID,
        serviceId: process.env.WK_SERVICE_ID
    }, nowS);
    cachedToken = { value, exp: nowS + TOKEN_LIFETIME_S };
    return value;
}

/* ── Time helpers ─────────────────────────────────────────────────── */

function localParts(date, tz) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(date);
    return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
}

// "YYYY-MM-DDTHH:mm" in the given zone — same shape Open-Meteo returns, which the charts key on
function localIso(isoOrDate, tz) {
    if (isoOrDate == null) return null;
    const p = localParts(new Date(isoOrDate), tz);
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// UTC instant of 00:00 local time in tz on `day` (YYYY-MM-DD), or today if omitted (DST-safe)
function localMidnightUtc(tz, now = new Date(), day = null) {
    const p = localParts(now, tz);
    const [y, m, d] = day ? day.split('-').map(Number) : [+p.year, +p.month, +p.day];
    const wallMidnight = Date.UTC(y, m - 1, d);
    let guess = wallMidnight;
    for (let i = 0; i < 2; i++) {
        const q = localParts(new Date(guess), tz);
        const asUtc = Date.UTC(+q.year, +q.month - 1, +q.day, +q.hour, +q.minute, +q.second);
        guess = wallMidnight - (asUtc - guess);
    }
    return new Date(guess);
}

function isValidTimeZone(tz) {
    if (typeof tz !== 'string' || tz.length > 64) return false;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
    } catch (e) {
        return false;
    }
}

/* ── Units / transforms ───────────────────────────────────────────── */

const round = (v, d = 0) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const cToF = (c) => (c == null ? null : round(c * 9 / 5 + 32, 1));
const kmhToMph = (k) => (k == null ? null : round(k / 1.609344, 1));
const mmToIn = (mm) => (mm == null ? null : round(mm / 25.4, 3));
const fracToPct = (f) => (f == null ? null : round(f * 100));

// WeatherKit reports an isolated 0% hour mid-event (e.g. 13, 0, 24); replace it with the neighbors' average
function fillPopDropouts(pops) {
    const out = pops.slice();
    for (let i = 1; i < out.length - 1; i++) {
        if (pops[i] === 0 && pops[i - 1] > 0 && pops[i + 1] > 0) {
            out[i] = Math.round((pops[i - 1] + pops[i + 1]) / 2);
        }
    }
    return out;
}

function transformHourly(hours, tz) {
    const rows = hours.map(h => ({
        time: localIso(h.forecastStart, tz),
        tempF: cToF(h.temperature),
        feelsLikeF: cToF(h.temperatureApparent),
        pop: fracToPct(h.precipitationChance),
        precipIn: mmToIn(h.precipitationAmount),
        precipType: h.precipitationType || null,
        cloud: fracToPct(h.cloudCover),
        humidity: fracToPct(h.humidity),
        windMph: kmhToMph(h.windSpeed),
        windGustMph: kmhToMph(h.windGust),
        windDir: h.windDirection ?? null,
        isDay: h.daylight ? 1 : 0,
        conditionCode: h.conditionCode || null
    }));
    const filled = fillPopDropouts(rows.map(r => r.pop ?? 0));
    rows.forEach((r, i) => { if (r.pop != null) r.pop = filled[i]; });
    return rows;
}

function transformDaily(days, tz) {
    return days.map(d => ({
        date: localIso(d.forecastStart, tz).slice(0, 10),
        highF: cToF(d.temperatureMax),
        lowF: cToF(d.temperatureMin),
        precipIn: mmToIn(d.precipitationAmount),
        snowIn: mmToIn(d.snowfallAmount),
        pop: fracToPct(d.precipitationChance),
        precipType: d.precipitationType || null,
        conditionCode: d.conditionCode || null,
        sunrise: localIso(d.sunrise, tz),
        sunset: localIso(d.sunset, tz),
        civilDawn: localIso(d.sunriseCivil, tz),
        civilDusk: localIso(d.sunsetCivil, tz),
        moonrise: localIso(d.moonrise, tz),
        moonset: localIso(d.moonset, tz),
        moonPhase: d.moonPhase || null
    }));
}

function transformCurrent(c, tz) {
    return {
        asOf: localIso(c.asOf, tz),
        tempF: cToF(c.temperature),
        feelsLikeF: cToF(c.temperatureApparent),
        dewPointF: cToF(c.temperatureDewPoint),
        humidity: fracToPct(c.humidity),
        windMph: kmhToMph(c.windSpeed),
        windGustMph: kmhToMph(c.windGust),
        windDir: c.windDirection ?? null,
        cloud: fracToPct(c.cloudCover),
        conditionCode: c.conditionCode || null,
        isDay: c.daylight ? 1 : 0,
        pressureMb: round(c.pressure, 1),
        uvIndex: c.uvIndex ?? null
    };
}

/* ── Request handling ─────────────────────────────────────────────── */

function parseQuery(q = {}, now = new Date()) {
    const lat = Number(q.lat);
    const lon = Number(q.lon);
    if (q.lat == null || q.lat === '' || !Number.isFinite(lat) || lat < -90 || lat > 90) {
        return { error: 'lat must be a number between -90 and 90' };
    }
    if (q.lon == null || q.lon === '' || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        return { error: 'lon must be a number between -180 and 180' };
    }
    const tz = q.tz || 'America/Chicago';
    if (!isValidTimeZone(tz)) return { error: 'tz must be an IANA time zone, e.g. America/Chicago' };
    const include = q.include || 'all';
    if (!['forecast', 'current', 'all'].includes(include)) return { error: 'include must be forecast, current, or all' };
    let day = null;
    if (q.day) {
        const today = Date.parse(localIso(now, tz).slice(0, 10));
        const asked = /^\d{4}-\d{2}-\d{2}$/.test(q.day) ? Date.parse(q.day) : NaN;
        if (!Number.isFinite(asked) || Math.abs(asked - today) > 86400000) {
            return { error: 'day must be YYYY-MM-DD within one day of today' };
        }
        day = q.day;
    }
    // ~100 m precision is plenty and keeps request URLs tidy
    return { lat: round(lat, 3), lon: round(lon, 3), tz, include, day };
}

function allowedOrigins() {
    return (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
}

function corsHeaders(origin) {
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Max-Age': '3600',
        'Vary': 'Origin'
    };
}

function respond(status, body, headers = {}) {
    return {
        statusCode: status,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
    };
}

async function fetchAttribution() {
    if (cachedAttribution) return cachedAttribution;
    try {
        const res = await fetch(`${WK_HOST}/attribution/en-US`);
        if (res.ok) {
            const a = await res.json();
            cachedAttribution = {
                serviceName: a.serviceName || 'Apple Weather',
                logoDark: a['logoDark@2x'] ? WK_HOST + a['logoDark@2x'] : null,
                logoLight: a['logoLight@2x'] ? WK_HOST + a['logoLight@2x'] : null
            };
        }
    } catch (e) {
        // attribution logo is best-effort; the text link is always returned
    }
    return cachedAttribution || { serviceName: 'Apple Weather', logoDark: null, logoLight: null };
}

async function fetchWeatherKit({ lat, lon, tz, include, day }, now = new Date()) {
    const sets = [];
    if (include !== 'forecast') sets.push('currentWeather');
    if (include !== 'current') sets.push('forecastHourly', 'forecastDaily');

    const params = new URLSearchParams({ dataSets: sets.join(','), timezone: tz });
    if (include !== 'current') {
        const start = localMidnightUtc(tz, now, day);
        params.set('hourlyStart', start.toISOString());
        params.set('hourlyEnd', new Date(start.getTime() + FORECAST_HOURS * 3600000).toISOString());
        params.set('dailyStart', start.toISOString());
        params.set('dailyEnd', new Date(start.getTime() + FORECAST_DAYS * 86400000).toISOString());
    }
    const res = await fetch(`${WK_HOST}/api/v1/weather/en/${lat}/${lon}?${params}`, {
        headers: { Authorization: `Bearer ${await getToken()}` }
    });
    if (!res.ok) {
        const err = new Error(`WeatherKit HTTP ${res.status}`);
        err.status = res.status;
        throw err;
    }
    return res.json();
}

async function handler(event) {
    const method = event?.requestContext?.http?.method || 'GET';
    const headers = Object.fromEntries(Object.entries(event?.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const origin = headers.origin;

    if (!origin || !allowedOrigins().includes(origin)) {
        return respond(403, { error: 'Origin not allowed' });
    }
    const cors = corsHeaders(origin);
    if (method === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
    if (method !== 'GET') return respond(405, { error: 'Method not allowed' }, cors);

    const query = parseQuery(event.queryStringParameters || {});
    if (query.error) return respond(400, { error: query.error }, cors);

    let wk;
    try {
        wk = await fetchWeatherKit(query);
    } catch (e) {
        console.error('WeatherKit request failed', e.message);
        return respond(502, { error: 'Upstream weather service unavailable' }, cors);
    }

    const meta = (wk.forecastHourly || wk.currentWeather || wk.forecastDaily || {}).metadata || {};
    const body = {
        location: { lat: query.lat, lon: query.lon, tz: query.tz },
        attribution: {
            ...(await fetchAttribution()),
            url: meta.attributionURL || 'https://developer.apple.com/weatherkit/data-source-attribution/'
        },
        expires: meta.expireTime || null
    };
    if (wk.currentWeather) body.current = transformCurrent(wk.currentWeather, query.tz);
    if (wk.forecastHourly) body.hourly = transformHourly(wk.forecastHourly.hours || [], query.tz);
    if (wk.forecastDaily) body.daily = transformDaily(wk.forecastDaily.days || [], query.tz);

    const maxAge = query.include === 'current' ? 300 : 1800;
    return respond(200, body, { ...cors, 'Cache-Control': `public, max-age=${maxAge}` });
}

module.exports = {
    handler,
    _internal: {
        makeToken, localMidnightUtc, localIso, fillPopDropouts, parseQuery,
        transformHourly, transformDaily, transformCurrent, cToF, kmhToMph, mmToIn,
        resetCaches: () => { cachedKey = null; cachedToken = null; cachedAttribution = null; }
    }
};
