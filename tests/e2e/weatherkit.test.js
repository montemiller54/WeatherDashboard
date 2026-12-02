/**
 * E2E tests for the WeatherKit relay integration, using mocked network responses
 * so they don't depend on live weather data or a deployed relay.
 */
const { test, expect } = require('@playwright/test');

const RELAY = 'https://relay.test/';
const DAYS = 8;

function localDate(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
}

const ATTRIBUTION = {
    serviceName: 'Apple Weather',
    logoDark: 'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_wht_en_2X_090122.png',
    url: 'https://developer.apple.com/weatherkit/data-source-attribution/'
};

// Relay forecast: 8 days of hourly data; rain chance 50% from 10:00-15:00 each day
function relayForecast() {
    const hourly = [];
    for (let i = 0; i < DAYS * 24; i++) {
        const h = i % 24;
        hourly.push({
            time: `${localDate(Math.floor(i / 24))}T${String(h).padStart(2, '0')}:00`,
            tempF: 30 + h, pop: h >= 10 && h <= 15 ? 50 : 0, cloud: 40, windMph: 5 + (h % 3), windDir: 180,
            isDay: h >= 7 && h < 17 ? 1 : 0
        });
    }
    const daily = [];
    for (let d = 0; d < DAYS + 1; d++) {
        const date = localDate(d);
        daily.push({
            date, highF: 99, lowF: -9, precipIn: 0.6 + d * 0.01, pop: 80, conditionCode: 'Snow',
            sunrise: `${date}T07:23`, sunset: `${date}T16:47`, civilDawn: `${date}T06:52`, civilDusk: `${date}T17:17`,
            moonrise: null, moonset: `${date}T12:52`, moonPhase: 'thirdQuarter'
        });
    }
    return { attribution: ATTRIBUTION, hourly, daily };
}

const RELAY_CURRENT = {
    attribution: ATTRIBUTION,
    current: { tempF: 47.6, feelsLikeF: 42.2, humidity: 64, windMph: 9.4, windDir: 184, conditionCode: 'Cloudy', isDay: 1 }
};

function wu5day() {
    const validTimeLocal = [0, 1, 2, 3, 4].map(d => `${localDate(d)}T07:00:00-0600`);
    return {
        validTimeLocal,
        qpf: [0.11, 0.22, 0.33, 0.44, 0.55],
        qpfSnow: [9, 9, 9, 9, 9],
        daypart: [{ iconCode: [32, 31, 32, 31, 32, 31, 32, 31, 32, 31] }]
    };
}

const PWS = {
    observations: [{
        stationID: 'KIAEARLH10', winddir: 315, humidity: 81,
        imperial: { temp: 41, heatIndex: 41, windChill: 35, windSpeed: 12, precipTotal: 0.12 }
    }]
};

/**
 * Mock config.js, the relay, Weather.com and other APIs.
 * @param {object} opts relayFails: relay returns 502; location: localStorage location to preset
 */
async function setup(page, { relayFails = false, location = null, nws = null } = {}) {
    const calls = { pws: 0, relay: [] };

    await page.route('**/config.js', route => route.fulfill({
        contentType: 'application/javascript',
        body: `const CONFIG = { WEATHER_COM_API_KEY: "test", VISUAL_CROSSING_API_KEY: "test", WEATHER_RELAY_URL: "${RELAY}", STATION_ID: "KIAEARLH10", GEOCODE: "41.47,-94.02" };`
    }));

    await page.route(`${RELAY}**`, route => {
        const url = new URL(route.request().url());
        calls.relay.push(url.searchParams.get('include'));
        if (relayFails) return route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"down"}' });
        const body = url.searchParams.get('include') === 'current' ? RELAY_CURRENT : relayForecast();
        return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
    });

    await page.route('**/api.weather.com/**', route => {
        const url = route.request().url();
        if (url.includes('/forecast/daily/5day')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify(wu5day()) });
        if (url.includes('/pws/observations/current')) {
            calls.pws++;
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify(PWS) });
        }
        return route.abort();
    });

    // Fallback forecast source (only used when the relay fails)
    await page.route('**/api.open-meteo.com/**', route => {
        const url = route.request().url();
        if (url.includes('current=')) {
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ current: { temperature_2m: 20, apparent_temperature: 10, relative_humidity_2m: 50, wind_speed_10m: 3, wind_direction_10m: 90, weather_code: 3, is_day: 1 } }) });
        }
        if (url.includes('daily=sunrise')) {
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ daily: { sunrise: [`${localDate()}T07:30`], sunset: [`${localDate()}T16:40`] } }) });
        }
        if (url.includes('models=ncep_nbm_conus')) return route.abort();
        if (url.includes('daily=precipitation_sum&')) {
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ daily: { precipitation_sum: [0] } }) });
        }
        const time = [], n = DAYS * 24;
        for (let i = 0; i < n; i++) time.push(`${localDate(Math.floor(i / 24))}T${String(i % 24).padStart(2, '0')}:00`);
        return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
                hourly: {
                    time, temperature_2m: time.map(() => 25), precipitation_probability: time.map(() => 10),
                    cloud_cover: time.map(() => 70), is_day: time.map(() => 0), wind_speed_10m: time.map(() => 4), wind_direction_10m: time.map(() => 90)
                },
                daily: {
                    time: Array.from({ length: DAYS }, (_, d) => localDate(d)),
                    temperature_2m_max: Array(DAYS).fill(30), temperature_2m_min: Array(DAYS).fill(20),
                    precipitation_sum: Array(DAYS).fill(0.05), weather_code: Array(DAYS).fill(3)
                }
            })
        });
    });

    for (const pattern of ['**/api.weather.gov/**', '**/weather.visualcrossing.com/**', '**/api.rainviewer.com/**']) {
        await page.route(pattern, route => route.abort());
    }
    // Registered last so they take precedence over the api.weather.gov block above (Playwright runs the newest route first)
    if (nws) {
        await page.route('**/api.weather.gov/points/**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ properties: { forecastGridData: 'https://api.weather.gov/gridpoints/TEST/1,1' } }) }));
        await page.route('**/api.weather.gov/gridpoints/**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(nws) }));
    }

    await page.addInitScript((loc) => {
        localStorage.clear();
        if (loc) localStorage.setItem('weatherDashboardLocation', JSON.stringify(loc));
    }, location);

    return calls;
}

async function chartData(page, canvasId, label) {
    await page.waitForFunction(id => window.Chart && Chart.getChart(id), canvasId, { timeout: 15000 });
    return page.evaluate(([id, lbl]) => {
        const ds = Chart.getChart(id).data.datasets.find(d => d.label === lbl);
        return ds ? ds.data.map(p => p.y) : null;
    }, [canvasId, label]);
}

test.describe('WeatherKit charts', () => {
    test('main dashboard plots 8 days of unsmoothed WeatherKit data with Weather.com totals', async ({ page }) => {
        await setup(page);
        await page.goto('/MainDashboard.html', { waitUntil: 'domcontentloaded' });

        const pop = await chartData(page, 'myLineChart', 'Chance of Precip');
        expect(pop).toHaveLength(192);
        expect(pop.slice(8, 18)).toEqual([0, 0, 50, 50, 50, 50, 50, 50, 0, 0]);

        const headers = page.locator('.day-summary');
        await expect(headers).toHaveCount(8);
        await expect(headers.nth(0)).toContainText('0.11 in');
        await expect(headers.nth(4)).toContainText('0.55 in');
        await expect(headers.nth(5)).toContainText('0.65 in');
        await expect(headers.nth(7)).toContainText('0.67 in');
        // High/low come from the hourly line (5am-to-5am), not the relay's daily values
        await expect(headers.nth(1)).toContainText('53°');
        await expect(headers.nth(1)).toContainText('30°');

        await expect(page.locator('#chart-attribution img')).toHaveAttribute('alt', 'Apple Weather');
        await expect(page.locator('#chart-attribution a')).toHaveAttribute('href', ATTRIBUTION.url);
    });

    test('Detail Graphs plots WeatherKit temperature, PoP, cloud and wind for 8 days', async ({ page }) => {
        await setup(page);
        await page.goto('/DetailGraphs.html', { waitUntil: 'domcontentloaded' });

        expect(await chartData(page, 'tempChart', 'Temperature')).toHaveLength(192);
        expect((await chartData(page, 'precipCloudChart', 'Cloud Cover')).every(v => v === 40)).toBe(true);
        const wind = await chartData(page, 'windChart', 'Wind Speed');
        expect(wind.slice(0, 6)).toEqual([5, 6, 7, 5, 6, 7]);
        await expect(page.locator('.day-summary')).toHaveCount(8);
        await expect(page.locator('#chart-attribution img')).toHaveAttribute('alt', 'Apple Weather');
    });

    test('scales Apple hourly chance to the NWS period chance and colors snow purple', async ({ page }) => {
        // NWS: 90% snow from 10:00 to 16:00 local today (Apple shows 50% for 10:00-15:00)
        const start = new Date(`${localDate()}T10:00:00`).toISOString();
        await setup(page, {
            nws: {
                properties: {
                    probabilityOfPrecipitation: { values: [{ validTime: `${start}/PT6H`, value: 90 }] },
                    weather: { values: [{ validTime: `${start}/PT6H`, value: [{ weather: 'snow' }] }] }
                }
            }
        });
        await page.goto('/MainDashboard.html', { waitUntil: 'domcontentloaded' });

        const pop = await chartData(page, 'myLineChart', 'Chance of Precip');
        expect(pop.slice(8, 18)).toEqual([0, 0, 90, 90, 90, 90, 90, 90, 0, 0]);
        const colors = await page.evaluate(() => {
            const seg = Chart.getChart('myLineChart').data.datasets.find(d => d.label === 'Chance of Precip').segment;
            return [seg.backgroundColor({ p1DataIndex: 12 }), seg.backgroundColor({ p1DataIndex: 20 })];
        });
        expect(colors[0]).toBe('rgba(178, 102, 255, 0.4)');
        expect(colors[1]).toBe('rgba(68, 136, 255, 0.4)');
    });

    test('falls back to Open-Meteo when the relay is down', async ({ page }) => {
        await setup(page, { relayFails: true });
        await page.goto('/DetailGraphs.html', { waitUntil: 'domcontentloaded' });

        const pop = await chartData(page, 'precipCloudChart', 'Chance of Precip');
        expect(pop).toHaveLength(192);
        expect(pop.every(v => v === 10)).toBe(true);
        await expect(page.locator('.day-summary')).toHaveCount(8);
        await expect(page.locator('#chart-attribution')).toBeEmpty();
    });
});

test.describe('Current conditions', () => {
    test('default location uses the WU station, with feels-like from wind chill', async ({ page }) => {
        const calls = await setup(page);
        await page.goto('/MainDashboard.html', { waitUntil: 'domcontentloaded' });

        await expect(page.locator('.current-temp')).toContainText('41');
        await expect(page.locator('.feels-like')).toContainText('35');
        await expect(page.locator('.wind-dir-text')).toHaveText('NW');
        expect(calls.pws).toBeGreaterThan(0);
        expect(calls.relay).toContain('current');
    });

    test('ZIP location uses WeatherKit current conditions and makes no WU station calls', async ({ page }) => {
        const calls = await setup(page, {
            location: { zipCode: '68349', city: 'Elmwood', state: 'NE', geocode: '40.84,-96.29', stationId: 'KNEELMWO8', isDefault: false }
        });
        await page.goto('/MainDashboard.html', { waitUntil: 'domcontentloaded' });

        await expect(page.locator('.current-temp')).toContainText('48');
        await expect(page.locator('.feels-like')).toContainText('42');
        await expect(page.locator('.wind-dir-text')).toHaveText('S');
        expect(calls.pws).toBe(0);
    });

    test('sunrise and sunset come from WeatherKit', async ({ page }) => {
        await setup(page);
        await page.goto('/MainDashboard.html', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('body')).toContainText('7:23');
        await expect(page.locator('body')).toContainText('4:47');
    });
});

test.describe('Almanac', () => {
    test('shows WeatherKit sun, twilight and moon data', async ({ page }) => {
        await setup(page);
        await page.goto('/Almanac.html', { waitUntil: 'domcontentloaded' });

        await expect(page.locator('#sunrise')).toHaveText('7:23 am');
        await expect(page.locator('#sunset')).toHaveText('4:47 pm');
        await expect(page.locator('#firstLight')).toHaveText('6:52 am');
        await expect(page.locator('#lastLight')).toHaveText('5:17 pm');
        await expect(page.locator('#moonrise')).toHaveText('No rise');
        await expect(page.locator('#moonset')).toHaveText('12:52 pm');
        await expect(page.locator('#phaseName')).toHaveText('Last Quarter');
        await expect(page.locator('#illumination')).toHaveText(/^\d{1,3}$/);
        await expect(page.locator('#almanac-attribution img')).toHaveAttribute('alt', 'Apple Weather');
    });

    test('falls back to Open-Meteo sun times and a calculated moon when the relay is down', async ({ page }) => {
        await setup(page, { relayFails: true });
        await page.goto('/Almanac.html', { waitUntil: 'domcontentloaded' });

        await expect(page.locator('#sunrise')).toHaveText('7:30 am');
        await expect(page.locator('#moonrise')).toHaveText('--');
        await expect(page.locator('#phaseName')).not.toHaveText('--');
        await expect(page.locator('#almanac-attribution')).toBeEmpty();
    });
});
