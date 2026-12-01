/**
 * Unit tests for the WeatherKit relay Lambda (relay/index.js)
 */

const crypto = require('crypto');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const TEST_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });

process.env.WK_PRIVATE_KEY = TEST_PEM;
process.env.WK_TEAM_ID = 'TEAM123456';
process.env.WK_KEY_ID = 'KEY1234567';
process.env.WK_SERVICE_ID = 'com.example.weather';
process.env.ALLOWED_ORIGINS = 'https://dash.example.com, http://localhost:8080';

global.fetch = jest.fn();

const { handler, _internal } = require('../../relay/index.js');

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString());

function event({ method = 'GET', origin = 'https://dash.example.com', query = {} } = {}) {
    return {
        requestContext: { http: { method } },
        headers: origin ? { origin } : {},
        queryStringParameters: query
    };
}

function okJson(body) {
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

const wkResponse = {
    currentWeather: {
        asOf: '2026-12-01T18:00:00Z', temperature: 10, temperatureApparent: 8, temperatureDewPoint: 2,
        humidity: 0.64, windSpeed: 16.09344, windGust: 32.18688, windDirection: 180, cloudCover: 0.5,
        conditionCode: 'PartlyCloudy', daylight: true, pressure: 1013.42, uvIndex: 2,
        metadata: { attributionURL: 'https://example.com/attribution', expireTime: '2026-12-01T19:00:00Z' }
    },
    forecastHourly: {
        metadata: { attributionURL: 'https://example.com/attribution', expireTime: '2026-12-01T19:00:00Z' },
        hours: [
            { forecastStart: '2026-12-01T06:00:00Z', temperature: 0, precipitationChance: 0.13, precipitationAmount: 25.4, cloudCover: 1, windSpeed: 0, daylight: false },
            { forecastStart: '2026-12-01T07:00:00Z', temperature: 0, precipitationChance: 0, precipitationAmount: 0, cloudCover: 1, windSpeed: 0, daylight: false },
            { forecastStart: '2026-12-01T08:00:00Z', temperature: 0, precipitationChance: 0.24, precipitationAmount: 0, cloudCover: 1, windSpeed: 0, daylight: false }
        ]
    },
    forecastDaily: {
        days: [{
            forecastStart: '2026-12-01T06:00:00Z', temperatureMax: 20, temperatureMin: -10,
            precipitationAmount: 12.7, snowfallAmount: 0, precipitationChance: 0.86, conditionCode: 'Rain',
            sunrise: '2026-12-01T13:23:00Z', sunset: '2026-12-01T22:47:00Z',
            sunriseCivil: '2026-12-01T12:52:00Z', sunsetCivil: '2026-12-01T23:17:00Z',
            moonrise: null, moonset: '2026-12-01T18:52:00Z', moonPhase: 'thirdQuarter'
        }]
    }
};

beforeEach(() => {
    jest.clearAllMocks();
    _internal.resetCaches();
});

describe('makeToken', () => {
    test('produces a valid ES256 JWT with Apple-required header and claims', () => {
        const token = _internal.makeToken(TEST_PEM, { teamId: 'T', keyId: 'K', serviceId: 'S' }, 1000);
        const [h, p, s] = token.split('.');
        expect(decode(h)).toEqual({ alg: 'ES256', kid: 'K', id: 'T.S' });
        expect(decode(p)).toEqual({ iss: 'T', iat: 1000, exp: 1000 + 1800, sub: 'S' });
        const valid = crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
        expect(valid).toBe(true);
    });
});

describe('time helpers', () => {
    test('localMidnightUtc returns 00:00 local in CST and CDT', () => {
        expect(_internal.localMidnightUtc('America/Chicago', new Date('2026-12-01T18:00:00Z')).toISOString())
            .toBe('2026-12-01T06:00:00.000Z');
        expect(_internal.localMidnightUtc('America/Chicago', new Date('2026-07-01T18:00:00Z')).toISOString())
            .toBe('2026-07-01T05:00:00.000Z');
    });

    test('localMidnightUtc can start on a given local date', () => {
        expect(_internal.localMidnightUtc('America/Chicago', new Date('2026-12-02T05:30:00Z'), '2026-12-02').toISOString())
            .toBe('2026-12-02T06:00:00.000Z');
        expect(_internal.localMidnightUtc('America/Anchorage', new Date('2026-12-02T05:30:00Z'), '2026-12-01').toISOString())
            .toBe('2026-12-01T09:00:00.000Z');
    });

    test('localMidnightUtc uses the local date, not the UTC date', () => {
        // 11 PM CST on Dec 1 is already Dec 2 in UTC
        expect(_internal.localMidnightUtc('America/Chicago', new Date('2026-12-02T05:00:00Z')).toISOString())
            .toBe('2026-12-01T06:00:00.000Z');
    });

    test('localIso formats in the requested zone and passes null through', () => {
        expect(_internal.localIso('2026-12-01T13:23:00Z', 'America/Chicago')).toBe('2026-12-01T07:23');
        expect(_internal.localIso('2026-12-01T13:23:00Z', 'America/Anchorage')).toBe('2026-12-01T04:23');
        expect(_internal.localIso(null, 'America/Chicago')).toBeNull();
    });
});

describe('unit conversion', () => {
    test('converts metric to US units', () => {
        expect(_internal.cToF(0)).toBe(32);
        expect(_internal.cToF(-40)).toBe(-40);
        expect(_internal.kmhToMph(16.09344)).toBe(10);
        expect(_internal.mmToIn(25.4)).toBe(1);
        expect(_internal.cToF(null)).toBeNull();
    });
});

describe('fillPopDropouts', () => {
    test('fills a single 0 between non-zero neighbors', () => {
        expect(_internal.fillPopDropouts([13, 0, 24])).toEqual([13, 19, 24]);
    });

    test('leaves real dry periods and edges alone', () => {
        expect(_internal.fillPopDropouts([0, 0, 5])).toEqual([0, 0, 5]);
        expect(_internal.fillPopDropouts([5, 0, 0, 5])).toEqual([5, 0, 0, 5]);
        expect(_internal.fillPopDropouts([0, 10])).toEqual([0, 10]);
    });
});

describe('parseQuery', () => {
    test('accepts valid input with defaults', () => {
        expect(_internal.parseQuery({ lat: '41.4712', lon: '-94.0234' }))
            .toEqual({ lat: 41.471, lon: -94.023, tz: 'America/Chicago', include: 'all', day: null });
    });

    test('accepts a day within one day of today in the requested zone', () => {
        const now = new Date('2026-12-02T05:30:00Z'); // 11:30 PM Dec 1 in Chicago
        expect(_internal.parseQuery({ lat: '1', lon: '1', day: '2026-12-01' }, now).day).toBe('2026-12-01');
        expect(_internal.parseQuery({ lat: '1', lon: '1', day: '2026-12-02' }, now).day).toBe('2026-12-02');
    });

    test.each([
        [{ lon: '1' }, /lat/],
        [{ lat: '91', lon: '1' }, /lat/],
        [{ lat: '1', lon: 'abc' }, /lon/],
        [{ lat: '1', lon: '1', tz: 'Not/AZone' }, /tz/],
        [{ lat: '1', lon: '1', include: 'radar' }, /include/],
        [{ lat: '1', lon: '1', day: '2020-01-01' }, /day/],
        [{ lat: '1', lon: '1', day: 'tomorrow' }, /day/]
    ])('rejects %j', (q, msg) => {
        expect(_internal.parseQuery(q).error).toMatch(msg);
    });
});

describe('handler', () => {
    test('rejects missing or unlisted origins', async () => {
        expect((await handler(event({ origin: null, query: { lat: '1', lon: '1' } }))).statusCode).toBe(403);
        expect((await handler(event({ origin: 'https://evil.example', query: { lat: '1', lon: '1' } }))).statusCode).toBe(403);
        expect(fetch).not.toHaveBeenCalled();
    });

    test('answers CORS preflight for allowed origins', async () => {
        const res = await handler(event({ method: 'OPTIONS', origin: 'http://localhost:8080' }));
        expect(res.statusCode).toBe(204);
        expect(res.headers['Access-Control-Allow-Origin']).toBe('http://localhost:8080');
    });

    test('returns 400 for bad input without calling WeatherKit', async () => {
        const res = await handler(event({ query: { lat: 'x', lon: '1' } }));
        expect(res.statusCode).toBe(400);
        expect(fetch).not.toHaveBeenCalled();
    });

    test('returns transformed data in US units', async () => {
        fetch.mockImplementation((url) => okJson(url.includes('/attribution/')
            ? { serviceName: 'Apple Weather', 'logoDark@2x': '/dark.png', 'logoLight@2x': '/light.png' }
            : wkResponse));

        const res = await handler(event({ query: { lat: '41.47', lon: '-94.02', tz: 'America/Chicago' } }));
        expect(res.statusCode).toBe(200);
        expect(res.headers['Access-Control-Allow-Origin']).toBe('https://dash.example.com');
        expect(res.headers['Cache-Control']).toBe('public, max-age=1800');

        const body = JSON.parse(res.body);
        expect(body.attribution).toEqual({
            serviceName: 'Apple Weather',
            logoDark: 'https://weatherkit.apple.com/dark.png',
            logoLight: 'https://weatherkit.apple.com/light.png',
            url: 'https://example.com/attribution'
        });
        expect(body.current).toMatchObject({ tempF: 50, feelsLikeF: 46.4, humidity: 64, windMph: 10, windGustMph: 20, cloud: 50, isDay: 1 });
        expect(body.hourly.map(h => h.time)).toEqual(['2026-12-01T00:00', '2026-12-01T01:00', '2026-12-01T02:00']);
        expect(body.hourly.map(h => h.pop)).toEqual([13, 19, 24]);
        expect(body.hourly[0]).toMatchObject({ tempF: 32, precipIn: 1, cloud: 100, isDay: 0 });
        expect(body.daily[0]).toMatchObject({
            date: '2026-12-01', highF: 68, lowF: 14, precipIn: 0.5, pop: 86,
            sunrise: '2026-12-01T07:23', civilDusk: '2026-12-01T17:17', moonrise: null, moonPhase: 'thirdQuarter'
        });
    });

    test('requests an 8-day hourly window from local midnight with a signed token', async () => {
        fetch.mockImplementation(() => okJson(wkResponse));
        await handler(event({ query: { lat: '41.47', lon: '-94.02', include: 'forecast' } }));

        const [url, opts] = fetch.mock.calls.find(([u]) => u.includes('/api/v1/weather/'));
        const params = new URL(url).searchParams;
        expect(params.get('dataSets')).toBe('forecastHourly,forecastDaily');
        const start = new Date(params.get('hourlyStart'));
        const end = new Date(params.get('hourlyEnd'));
        expect((end - start) / 3600000).toBe(192);
        expect(_internal.localIso(start, 'America/Chicago').slice(11)).toBe('00:00');
        expect(opts.headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    });

    test('include=current asks only for current weather and caches briefly', async () => {
        fetch.mockImplementation(() => okJson({ currentWeather: wkResponse.currentWeather }));
        const res = await handler(event({ query: { lat: '41.47', lon: '-94.02', include: 'current' } }));
        const [url] = fetch.mock.calls.find(([u]) => u.includes('/api/v1/weather/'));
        expect(new URL(url).searchParams.get('dataSets')).toBe('currentWeather');
        expect(new URL(url).searchParams.get('hourlyStart')).toBeNull();
        expect(res.headers['Cache-Control']).toBe('public, max-age=300');
    });

    test('returns 502 when WeatherKit fails', async () => {
        fetch.mockImplementation(() => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) }));
        const res = await handler(event({ query: { lat: '41.47', lon: '-94.02' } }));
        expect(res.statusCode).toBe(502);
        expect(res.headers['Access-Control-Allow-Origin']).toBe('https://dash.example.com');
    });
});
