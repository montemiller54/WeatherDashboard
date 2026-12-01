/**
 * Unit tests for ForecastData (forecastData.js)
 */

const localStorageMock = (() => {
    let store = {};
    return {
        getItem: jest.fn(key => (key in store ? store[key] : null)),
        setItem: jest.fn((key, value) => { store[key] = String(value); }),
        removeItem: jest.fn(key => { delete store[key]; }),
        key: jest.fn(i => Object.keys(store)[i] || null),
        get length() { return Object.keys(store).length; },
        clear: () => { store = {}; }
    };
})();

global.localStorage = localStorageMock;
global.fetch = jest.fn();
global.CONFIG = { WEATHER_COM_API_KEY: 'wu-key', WEATHER_RELAY_URL: 'https://relay.example', GEOCODE: '41.47,-94.02' };
global.WeatherApi = require('../../weatherApi.js');
const ForecastData = require('../../forecastData.js');

const okJson = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

// 2 days of hourly WeatherKit rows starting at local midnight
function wkBody() {
    const hourly = [];
    for (let i = 0; i < 48; i++) {
        const day = i < 24 ? '2026-12-01' : '2026-12-02';
        hourly.push({ time: `${day}T${String(i % 24).padStart(2, '0')}:00`, tempF: 30 + i, pop: i % 10, cloud: 50, isDay: 1, windMph: 5, windDir: 180 });
    }
    return {
        attribution: { serviceName: 'Apple Weather', logoDark: 'https://x/logo.png', url: 'https://x/sources' },
        hourly,
        daily: [
            { date: '2026-12-01', highF: 99, lowF: 0, precipIn: 0.2, conditionCode: 'Rain' },
            { date: '2026-12-02', highF: 99, lowF: 0, precipIn: 0.3, conditionCode: 'MostlyClear' }
        ]
    };
}

function wu5day() {
    return {
        validTimeLocal: ['2026-12-01T07:00:00-0600', '2026-12-02T07:00:00-0600'],
        qpf: [0.41, 0],
        qpfSnow: [3.5, 0],
        daypart: [{ iconCode: [null, 27, 32, 31] }]
    };
}

beforeEach(() => {
    localStorageMock.clear();
    jest.clearAllMocks();
    global.LocationService = undefined;
});

describe('wkToTwcIcon', () => {
    test('maps WeatherKit conditions to TWC day icons', () => {
        expect(ForecastData.wkToTwcIcon('Clear')).toBe(32);
        expect(ForecastData.wkToTwcIcon('Rain')).toBe(12);
        expect(ForecastData.wkToTwcIcon('HeavySnow')).toBe(42);
    });

    test('uses night variants when available', () => {
        expect(ForecastData.wkToTwcIcon('Clear', false)).toBe(31);
        expect(ForecastData.wkToTwcIcon('PartlyCloudy', false)).toBe(29);
        expect(ForecastData.wkToTwcIcon('Rain', false)).toBe(12);
    });

    test('defaults unknown conditions to mostly sunny', () => {
        expect(ForecastData.wkToTwcIcon('SomethingNew')).toBe(34);
    });
});

describe('applyDerivedHighLow', () => {
    test('groups hours 5am-to-5am so early-morning hours count toward the previous day', () => {
        const data = {
            timeValues: ['2026-12-01T05:00', '2026-12-01T15:00', '2026-12-02T03:00', '2026-12-02T05:00'],
            tempFValues: [40, 60, 20, 35],
            dailyTime: ['2026-12-01', '2026-12-02'],
            dailyMax: [0, 0],
            dailyMin: [0, 0]
        };
        ForecastData.applyDerivedHighLow(data);
        expect(data.dailyMax).toEqual([60, 35]);
        expect(data.dailyMin).toEqual([20, 35]);
    });
});

describe('load (WeatherKit path)', () => {
    test('uses relay data, Weather.com qpf (not qpfSnow) and daytime icons', async () => {
        fetch.mockImplementation((url) => okJson(url.startsWith('https://relay.example') ? wkBody() : wu5day()));
        const data = await ForecastData.load();

        expect(data.source).toBe('weatherkit');
        expect(data.attribution.serviceName).toBe('Apple Weather');
        expect(data.timeValues).toHaveLength(48);
        expect(data.dailyTime).toEqual(['2026-12-01', '2026-12-02']);
        expect(data.dailyPrecip).toEqual([0.41, 0]);
        // Day 0 daytime icon is null (already passed) → keep WeatherKit's Rain (12); day 1 → WU 32
        expect(data.iconCodes).toEqual([12, 32]);
        // High/low come from the hourly temps, not the relay's daily values
        expect(data.dailyMax[0]).toBe(30 + 28);
        expect(data.dailyMin[0]).toBe(35);
    });

    test('sends location and time zone to the relay and caches by date', async () => {
        fetch.mockImplementation((url) => okJson(url.startsWith('https://relay.example') ? wkBody() : wu5day()));
        await ForecastData.load();
        const relayCall = fetch.mock.calls.find(([u]) => u.startsWith('https://relay.example'))[0];
        expect(relayCall).toMatch(/^https:\/\/relay\.example\?lat=41\.47&lon=-94\.02&tz=[^&]+&include=forecast&day=\d{4}-\d{2}-\d{2}$/);

        fetch.mockClear();
        await ForecastData.load();
        expect(fetch).not.toHaveBeenCalled();
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
        expect(keys).toContain(`wxcache:wk:forecast:41.47,-94.02:${WeatherApi.localDateString()}`);
    });

    test("uses the location's time zone and date, not the screen's", async () => {
        global.LocationService = { getGeocode: () => '64.84,-147.72' };
        fetch.mockImplementation((url) => {
            if (url.includes('timezone=auto&forecast_days=1')) return okJson({ timezone: 'America/Anchorage' });
            return okJson(url.startsWith('https://relay.example') ? wkBody() : wu5day());
        });
        await ForecastData.load();
        const relayCall = fetch.mock.calls.find(([u]) => u.startsWith('https://relay.example'))[0];
        expect(relayCall).toContain('tz=America%2FAnchorage');
        expect(relayCall).toContain(`day=${ForecastData.dateInZone('America/Anchorage')}`);
    });

    test('uses LocationService geocode when available', async () => {
        global.LocationService = { getGeocode: () => '64.84,-147.72' };
        fetch.mockImplementation((url) => okJson(url.startsWith('https://relay.example') ? wkBody() : wu5day()));
        await ForecastData.load();
        expect(fetch.mock.calls.some(([u]) => u.includes('lat=64.84&lon=-147.72'))).toBe(true);
    });
});

describe('load (fallback path)', () => {
    function openMeteo() {
        return {
            hourly: {
                time: ['2026-12-01T00:00', '2026-12-01T01:00'],
                temperature_2m: [30, 31], precipitation_probability: [0, 10], cloud_cover: [100, 0],
                is_day: [0, 0], wind_speed_10m: [3, 4], wind_direction_10m: [90, 90]
            },
            daily: { time: ['2026-12-01'], temperature_2m_max: [40], temperature_2m_min: [20], precipitation_sum: [0.5], weather_code: [61] }
        };
    }

    test('falls back to Open-Meteo with NBM cloud and NWS overlay when the relay fails', async () => {
        fetch.mockImplementation((url) => {
            if (url.startsWith('https://relay.example')) return Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve({}) });
            if (url.includes('models=ncep_nbm_conus')) return okJson({ hourly: { time: ['2026-12-01T00:00'], cloud_cover: [42] } });
            if (url.includes('api.open-meteo.com')) return okJson(openMeteo());
            if (url.includes('api.weather.gov/points')) return okJson({ properties: { forecastHourly: 'https://nws/hourly' } });
            if (url === 'https://nws/hourly') {
                return okJson({ properties: { periods: [{ startTime: '2026-12-01T01:00:00-06:00', temperature: 33, probabilityOfPrecipitation: { value: 70 }, windSpeed: '10 to 15 mph', windDirection: 'NW' }] } });
            }
            return okJson({ validTimeLocal: [], qpf: [] });
        });

        const data = await ForecastData.load();
        expect(data.source).toBe('fallback');
        expect(data.attribution).toBeNull();
        expect(data.cloudCoverValues).toEqual([42, 0]);
        expect(data.tempFValues).toEqual([30, 33]);
        expect(data.probPrecipValues).toEqual([0, 70]);
        expect(data.windSpeedValues).toEqual([3, 12.5]);
        expect(data.windDirectionValues).toEqual([90, 315]);
        expect(data.iconCodes).toEqual([11]);
    });

    test('falls back when the relay URL is not configured', async () => {
        const saved = CONFIG.WEATHER_RELAY_URL;
        CONFIG.WEATHER_RELAY_URL = '';
        fetch.mockImplementation((url) => (url.includes('api.open-meteo.com') ? okJson(openMeteo()) : Promise.reject(new Error('offline'))));
        const data = await ForecastData.load();
        expect(data.source).toBe('fallback');
        expect(fetch.mock.calls.some(([u]) => u.startsWith('https://relay.example'))).toBe(false);
        CONFIG.WEATHER_RELAY_URL = saved;
    });
});

describe('renderAttribution', () => {
    test('shows the Apple Weather mark and a data sources link', () => {
        const el = { innerHTML: '' };
        ForecastData.renderAttribution(el, { serviceName: 'Apple Weather', logoDark: 'https://x/logo.png', url: 'https://x/sources' });
        expect(el.innerHTML).toContain('src="https://x/logo.png"');
        expect(el.innerHTML).toContain('href="https://x/sources"');
    });

    test('clears the container when there is no WeatherKit data', () => {
        const el = { innerHTML: 'old' };
        ForecastData.renderAttribution(el, null);
        expect(el.innerHTML).toBe('');
    });
});

describe('loadCurrent', () => {
    test('maps WeatherKit current conditions, including night icons', async () => {
        fetch.mockImplementation(() => okJson({
            attribution: { serviceName: 'Apple Weather' },
            current: { tempF: 47.6, feelsLikeF: 42.1, humidity: 72, windMph: 9.4, windDir: 184, conditionCode: 'Clear', isDay: 0 }
        }));
        const cur = await ForecastData.loadCurrent();
        expect(cur).toMatchObject({ source: 'weatherkit', tempF: 47.6, feelsLikeF: 42.1, humidity: 72, windDir: 184, isDay: false, iconCode: 31 });
        expect(fetch.mock.calls.some(([u]) => u.startsWith('https://relay.example') && u.includes('include=current'))).toBe(true);
    });

    test('falls back to Open-Meteo current conditions', async () => {
        fetch.mockImplementation((url) => (url.startsWith('https://relay.example')
            ? Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve({}) })
            : okJson({ current: { temperature_2m: 30, apparent_temperature: 22, relative_humidity_2m: 80, wind_speed_10m: 12, wind_direction_10m: 270, weather_code: 71, is_day: 1 } })));
        const cur = await ForecastData.loadCurrent();
        expect(cur).toMatchObject({ source: 'fallback', tempF: 30, feelsLikeF: 22, isDay: true, iconCode: 13 });
    });
});

describe('loadAstronomy', () => {
    test('uses WeatherKit daily sun/moon data for today', async () => {
        fetch.mockImplementation(() => okJson({
            daily: [{ date: '2026-12-01', sunrise: '2026-12-01T07:23', sunset: '2026-12-01T16:47', civilDawn: '2026-12-01T06:52', civilDusk: '2026-12-01T17:17', moonrise: null, moonset: '2026-12-01T12:52', moonPhase: 'thirdQuarter' }]
        }));
        const astro = await ForecastData.loadAstronomy(new Date('2026-12-01T18:00:00Z'));
        expect(astro).toMatchObject({
            source: 'weatherkit', sunrise: '2026-12-01T07:23', civilDusk: '2026-12-01T17:17',
            moonrise: null, moonset: '2026-12-01T12:52', moonTimesKnown: true, moonPhaseName: 'Last Quarter'
        });
        expect(astro.illumination).toBeGreaterThanOrEqual(0);
        expect(astro.illumination).toBeLessThanOrEqual(100);
    });

    test('falls back to Open-Meteo sun times and a calculated moon', async () => {
        fetch.mockImplementation((url) => (url.startsWith('https://relay.example')
            ? Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve({}) })
            : okJson({ daily: { sunrise: ['2026-12-01T07:23'], sunset: ['2026-12-01T16:47'] } })));
        const astro = await ForecastData.loadAstronomy(new Date('2024-01-25T17:54:00Z'));
        expect(astro).toMatchObject({ source: 'fallback', sunrise: '2026-12-01T07:23', civilDawn: null, moonTimesKnown: false, moonPhaseName: 'Full Moon', illumination: 100 });
    });
});

describe('moon calculations', () => {
    test.each([
        ['2024-01-11T11:57:00Z', 0, 'New Moon'],
        ['2024-01-18T03:53:00Z', 50, 'First Quarter'],
        ['2024-01-25T17:54:00Z', 100, 'Full Moon'],
        ['2024-02-02T23:18:00Z', 50, 'Last Quarter']
    ])('%s → %i%% %s', (iso, pct, name) => {
        const d = new Date(iso);
        expect(Math.abs(ForecastData.moonIllumination(d) - pct)).toBeLessThanOrEqual(1);
        expect(ForecastData.moonPhaseName(d)).toBe(name);
    });

    test('names crescents and gibbous phases by waxing/waning', () => {
        expect(ForecastData.moonPhaseName(new Date('2024-01-14T12:00:00Z'))).toBe('Waxing Crescent');
        expect(ForecastData.moonPhaseName(new Date('2024-01-22T12:00:00Z'))).toBe('Waxing Gibbous');
        expect(ForecastData.moonPhaseName(new Date('2024-01-29T12:00:00Z'))).toBe('Waning Gibbous');
        expect(ForecastData.moonPhaseName(new Date('2024-02-06T12:00:00Z'))).toBe('Waning Crescent');
    });
});

describe('to12Hour', () => {
    test('formats local ISO times as zero-padded 12-hour strings', () => {
        expect(ForecastData.to12Hour('2026-12-01T07:23')).toBe('07:23 AM');
        expect(ForecastData.to12Hour('2026-12-01T16:47')).toBe('04:47 PM');
        expect(ForecastData.to12Hour('2026-12-01T00:05')).toBe('12:05 AM');
        expect(ForecastData.to12Hour('2026-12-01T12:30')).toBe('12:30 PM');
        expect(ForecastData.to12Hour(null)).toBeNull();
    });
});
