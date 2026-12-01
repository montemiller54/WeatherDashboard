/**
 * ForecastData — builds the hourly/daily forecast used by the chart pages.
 *
 * Primary source: Apple WeatherKit via the relay (CONFIG.WEATHER_RELAY_URL).
 * Fallback:       Open-Meteo hourly, NBM cloud cover, and the NWS hourly overlay.
 * Overlay:        Weather.com 5-day forecast for daily precip totals and icons (days 0-4).
 *
 * Depends on WeatherApi (weatherApi.js) and, in the browser, LocationService/CONFIG.
 */

const ForecastData = {
    DAYS: 8,
    WK_TTL_MIN: 30,
    WU_TTL_MIN: 60,

    // WeatherKit conditionCode → TWC daytime icon code
    WK_TO_TWC_DAY: {
        Clear: 32, MostlyClear: 34, PartlyCloudy: 30, MostlyCloudy: 28, Cloudy: 26,
        Foggy: 20, Haze: 21, Smoky: 22, Breezy: 23, Windy: 24, BlowingDust: 19,
        Drizzle: 9, Rain: 12, HeavyRain: 40, SunShowers: 39,
        IsolatedThunderstorms: 37, ScatteredThunderstorms: 38, Thunderstorms: 4, StrongStorms: 3,
        Frigid: 25, Hot: 36, Hail: 17,
        Flurries: 13, SunFlurries: 41, Snow: 16, HeavySnow: 42, Blizzard: 43, BlowingSnow: 15,
        FreezingDrizzle: 8, FreezingRain: 10, Sleet: 18, WintryMix: 7,
        MixedRainAndSleet: 6, MixedRainAndSnow: 5, MixedSnowAndSleet: 7,
        TropicalStorm: 1, Hurricane: 2
    },

    // Night variants where TWC has a distinct icon
    WK_TO_TWC_NIGHT: {
        Clear: 31, MostlyClear: 33, PartlyCloudy: 29, MostlyCloudy: 27,
        SunShowers: 45, SunFlurries: 46, ScatteredThunderstorms: 47
    },

    // Open-Meteo WMO weather code → TWC icon code (fallback path)
    WMO_TO_TWC: {
        0: 32, 1: 34, 2: 30, 3: 26, 45: 20, 48: 20,
        51: 9, 53: 9, 55: 9, 56: 8, 57: 8,
        61: 11, 63: 12, 65: 40, 66: 10, 67: 10,
        71: 13, 73: 14, 75: 16, 77: 18,
        80: 39, 81: 39, 82: 40, 85: 41, 86: 42,
        95: 47, 96: 47, 99: 47
    },

    wkToTwcIcon(code, isDay = true) {
        if (!isDay && this.WK_TO_TWC_NIGHT[code] !== undefined) return this.WK_TO_TWC_NIGHT[code];
        return this.WK_TO_TWC_DAY[code] ?? 34;
    },

    geocode() {
        if (typeof LocationService !== 'undefined') return LocationService.getGeocode();
        return CONFIG.GEOCODE;
    },

    timeZone() {
        try {
            return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago';
        } catch (e) {
            return 'America/Chicago';
        }
    },

    // IANA time zone of the location (not the screen), so times match the location's clock
    async locationTimeZone(geocode) {
        const [lat, lon] = geocode.split(',').map(s => s.trim());
        try {
            const meta = await WeatherApi.cachedFetchJson(
                `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=auto&forecast_days=1`,
                `tz:${geocode}`,
                30 * 24 * 60
            );
            if (meta && typeof meta.timezone === 'string' && meta.timezone) return meta.timezone;
        } catch (e) {
            console.warn('Time zone lookup failed → using this screen\'s time zone', e);
        }
        return this.timeZone();
    },

    // Today's date (YYYY-MM-DD) in the given time zone
    dateInZone(tz, now = new Date()) {
        try {
            return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
        } catch (e) {
            return WeatherApi.localDateString(now);
        }
    },

    relayUrl() {
        return (typeof CONFIG !== 'undefined' && CONFIG.WEATHER_RELAY_URL) || '';
    },

    /**
     * Fetch from the WeatherKit relay (cached in localStorage).
     * @param {'forecast'|'current'|'all'} include
     */
    async fetchRelay(geocode, include = 'forecast') {
        const base = this.relayUrl();
        if (!base) throw new Error('WEATHER_RELAY_URL is not configured');
        const [lat, lon] = geocode.split(',').map(s => s.trim());
        const tz = await this.locationTimeZone(geocode);
        const day = this.dateInZone(tz);
        const sep = base.includes('?') ? '&' : '?';
        // The date keeps both the browser's HTTP cache and localStorage from reusing yesterday's
        // series (which starts at the previous local midnight) after midnight
        const url = `${base}${sep}lat=${lat}&lon=${lon}&tz=${encodeURIComponent(tz)}&include=${include}&day=${day}`;
        const key = `wk:${include}:${geocode}:${day}`;
        const ttl = include === 'current' ? 5 : this.WK_TTL_MIN;
        return WeatherApi.cachedFetchJson(url, key, ttl);
    },

    fromWeatherKit(wk) {
        const hours = (wk.hourly || []).slice(0, this.DAYS * 24);
        const days = (wk.daily || []).slice(0, this.DAYS);
        if (hours.length < 24 || days.length === 0) throw new Error('WeatherKit response is missing forecast data');
        return {
            source: 'weatherkit',
            attribution: wk.attribution || null,
            timeValues: hours.map(h => h.time),
            tempFValues: hours.map(h => h.tempF),
            probPrecipValues: hours.map(h => h.pop ?? 0),
            cloudCoverValues: hours.map(h => h.cloud),
            isDayValues: hours.map(h => h.isDay),
            windSpeedValues: hours.map(h => h.windMph),
            windDirectionValues: hours.map(h => h.windDir),
            dailyTime: days.map(d => d.date),
            dailyMax: days.map(d => d.highF),
            dailyMin: days.map(d => d.lowF),
            dailyPrecip: days.map(d => d.precipIn ?? 0),
            iconCodes: days.map(d => this.wkToTwcIcon(d.conditionCode, true))
        };
    },

    async fromFallback(geocode) {
        const [lat, lon] = geocode.split(',').map(s => s.trim());
        const omUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&forecast_days=${this.DAYS}`
            + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum'
            + '&hourly=temperature_2m,precipitation_probability,cloud_cover,is_day,wind_speed_10m,wind_direction_10m'
            + '&timezone=auto&wind_speed_unit=mph&temperature_unit=fahrenheit&precipitation_unit=inch';
        // NBM (National Blend of Models) cloud cover is far less noisy than raw GFS; CONUS only
        const nbmPromise = fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&forecast_days=${this.DAYS}&hourly=cloud_cover&models=ncep_nbm_conus&timezone=auto`)
            .then(r => (r.ok ? r.json() : null))
            .catch(() => null);

        const res = await fetch(omUrl);
        if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
        const om = await res.json();

        const data = {
            source: 'fallback',
            attribution: null,
            timeValues: om.hourly.time,
            tempFValues: om.hourly.temperature_2m,
            probPrecipValues: om.hourly.precipitation_probability,
            cloudCoverValues: om.hourly.cloud_cover,
            isDayValues: om.hourly.is_day,
            windSpeedValues: om.hourly.wind_speed_10m,
            windDirectionValues: om.hourly.wind_direction_10m,
            dailyTime: om.daily.time,
            dailyMax: om.daily.temperature_2m_max,
            dailyMin: om.daily.temperature_2m_min,
            dailyPrecip: om.daily.precipitation_sum,
            iconCodes: om.daily.weather_code.map(c => this.WMO_TO_TWC[c] ?? 34)
        };

        const nbm = await nbmPromise;
        if (nbm?.hourly?.time && nbm.hourly.cloud_cover) {
            const byTime = {};
            nbm.hourly.time.forEach((t, i) => { byTime[t] = nbm.hourly.cloud_cover[i]; });
            data.cloudCoverValues = data.timeValues.map((t, i) => byTime[t] ?? data.cloudCoverValues[i]);
        }

        try {
            await this.applyNwsOverlay(data, lat, lon);
        } catch (err) {
            console.error('NWS overlay failed → keeping Open-Meteo data', err);
        }
        return data;
    },

    // Replace temperature, PoP and wind with the NWS hourly forecast where it has data
    async applyNwsOverlay(data, lat, lon) {
        const points = await (await fetch(`https://api.weather.gov/points/${lat},${lon}`)).json();
        const periods = (await (await fetch(points.properties.forecastHourly)).json()).properties.periods;
        const dirMap = {
            N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
            S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5
        };
        const nws = {};
        for (const p of periods) {
            const nums = (p.windSpeed || '').match(/\d+/g) || [];
            nws[p.startTime.substring(0, 16)] = {
                temp: p.temperature,
                pop: p.probabilityOfPrecipitation?.value ?? 0,
                // "10 to 15 mph" → average
                wind: nums.length > 1 ? (parseInt(nums[0], 10) + parseInt(nums[1], 10)) / 2 : (nums[0] ? parseInt(nums[0], 10) : 0),
                dir: dirMap[p.windDirection] ?? 0
            };
        }
        data.timeValues.forEach((t, i) => {
            const n = nws[t];
            if (!n) return;
            data.tempFValues[i] = n.temp;
            data.probPrecipValues[i] = n.pop;
            data.windSpeedValues[i] = n.wind;
            data.windDirectionValues[i] = n.dir;
        });
    },

    // Daily high/low from the plotted hourly temps, grouped 5am-to-5am so headers match the line
    applyDerivedHighLow(data) {
        const byDay = {};
        data.timeValues.forEach((t, i) => {
            const v = data.tempFValues[i];
            if (v == null || Number.isNaN(v)) return;
            let day = t.slice(0, 10);
            if (parseInt(t.slice(11, 13), 10) < 5) {
                const d = new Date(`${day}T12:00:00Z`);
                d.setUTCDate(d.getUTCDate() - 1);
                day = d.toISOString().slice(0, 10);
            }
            (byDay[day] ||= []).push(v);
        });
        data.dailyTime.forEach((day, i) => {
            if (byDay[day]?.length) {
                data.dailyMax[i] = Math.max(...byDay[day]);
                data.dailyMin[i] = Math.min(...byDay[day]);
            }
        });
    },

    // Weather.com 5-day: precip totals (qpf) and daytime icons for the days it covers
    async applyWeatherCom(data, geocode) {
        const url = `https://api.weather.com/v3/wx/forecast/daily/5day?geocode=${geocode}&units=e&language=en-US&format=json&apiKey=${CONFIG.WEATHER_COM_API_KEY}`;
        const wu = await WeatherApi.cachedFetchJson(url, `wu5day:${geocode}:${WeatherApi.localDateString()}`, this.WU_TTL_MIN);
        const daypart = wu.daypart && wu.daypart[0];
        data.dailyTime.forEach((day, i) => {
            const w = (wu.validTimeLocal || []).findIndex(t => t.slice(0, 10) === day);
            if (w < 0) return;
            // qpf already includes snow's liquid equivalent; qpfSnow is snow depth, so don't add it
            data.dailyPrecip[i] = wu.qpf[w] || 0;
            // Daytime part is index 2w; it's null once today's daytime has passed, so keep the existing icon
            const icon = daypart?.iconCode?.[2 * w];
            if (icon != null) data.iconCodes[i] = icon;
        });
    },

    /**
     * Load the forecast for the current location.
     * @returns {Promise<Object>} hourly arrays, daily arrays (TWC icon codes), source, attribution
     */
    async load() {
        const geocode = this.geocode();
        let data;
        try {
            data = this.fromWeatherKit(await this.fetchRelay(geocode, 'forecast'));
        } catch (err) {
            console.warn('WeatherKit relay unavailable → using Open-Meteo/NWS', err);
            data = await this.fromFallback(geocode);
        }
        this.applyDerivedHighLow(data);
        try {
            await this.applyWeatherCom(data, geocode);
        } catch (err) {
            console.error('Weather.com 5-day fetch failed → keeping forecast totals/icons', err);
        }
        return data;
    },

    /**
     * Current conditions for the location (WeatherKit, falling back to Open-Meteo).
     * @returns {Promise<Object>} tempF, feelsLikeF, humidity, windMph, windDir, iconCode (TWC), isDay, source, attribution
     */
    async loadCurrent() {
        const geocode = this.geocode();
        try {
            const wk = await this.fetchRelay(geocode, 'current');
            const c = wk.current;
            if (!c || c.tempF == null) throw new Error('WeatherKit response is missing current conditions');
            return {
                source: 'weatherkit',
                attribution: wk.attribution || null,
                tempF: c.tempF,
                feelsLikeF: c.feelsLikeF,
                humidity: c.humidity,
                windMph: c.windMph,
                windDir: c.windDir,
                isDay: c.isDay === 1,
                iconCode: this.wkToTwcIcon(c.conditionCode, c.isDay === 1)
            };
        } catch (err) {
            console.warn('WeatherKit current conditions unavailable → using Open-Meteo', err);
        }
        const [lat, lon] = geocode.split(',').map(s => s.trim());
        const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
            + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code,is_day'
            + '&timezone=auto&wind_speed_unit=mph&temperature_unit=fahrenheit');
        if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
        const c = (await res.json()).current;
        return {
            source: 'fallback',
            attribution: null,
            tempF: c.temperature_2m,
            feelsLikeF: c.apparent_temperature,
            humidity: c.relative_humidity_2m,
            windMph: c.wind_speed_10m,
            windDir: c.wind_direction_10m,
            isDay: c.is_day === 1,
            iconCode: this.WMO_TO_TWC[c.weather_code] ?? 34
        };
    },

    /**
     * Today's sun and moon data (WeatherKit, falling back to Open-Meteo sun times + calculated moon).
     * Times are "YYYY-MM-DDTHH:mm" local strings. moonrise/moonset are null when there is none today;
     * moonTimesKnown is false when the fallback can't provide them.
     */
    async loadAstronomy(now = new Date()) {
        const geocode = this.geocode();
        const illumination = this.moonIllumination(now);
        try {
            const wk = await this.fetchRelay(geocode, 'forecast');
            const d = (wk.daily || [])[0];
            if (!d || !d.sunrise) throw new Error('WeatherKit response is missing daily sun data');
            return {
                source: 'weatherkit',
                attribution: wk.attribution || null,
                sunrise: d.sunrise,
                sunset: d.sunset,
                civilDawn: d.civilDawn,
                civilDusk: d.civilDusk,
                moonrise: d.moonrise,
                moonset: d.moonset,
                moonTimesKnown: true,
                moonPhaseName: this.MOON_PHASE_NAMES[d.moonPhase] || this.moonPhaseName(now),
                illumination
            };
        } catch (err) {
            console.warn('WeatherKit astronomy unavailable → using Open-Meteo sun times', err);
        }
        const [lat, lon] = geocode.split(',').map(s => s.trim());
        const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=sunrise,sunset&forecast_days=1&timezone=auto`);
        if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
        const daily = (await res.json()).daily;
        return {
            source: 'fallback',
            attribution: null,
            sunrise: daily.sunrise[0],
            sunset: daily.sunset[0],
            civilDawn: null,
            civilDusk: null,
            moonrise: null,
            moonset: null,
            moonTimesKnown: false,
            moonPhaseName: this.moonPhaseName(now),
            illumination
        };
    },

    MOON_PHASE_NAMES: {
        new: 'New Moon', waxingCrescent: 'Waxing Crescent', firstQuarter: 'First Quarter', waxingGibbous: 'Waxing Gibbous',
        full: 'Full Moon', waningGibbous: 'Waning Gibbous', thirdQuarter: 'Last Quarter', waningCrescent: 'Waning Crescent'
    },

    // Moon phase angle in degrees (0 = full, 180 = new) and whether it's waxing — Meeus, Astronomical Algorithms ch. 48
    moonPhaseAngle(date) {
        const rad = Math.PI / 180;
        const T = (date.getTime() / 86400000 + 2440587.5 - 2451545) / 36525;
        const D = (297.8501921 + 445267.1114034 * T) % 360;
        const M = (357.5291092 + 35999.0502909 * T) % 360;
        const Mp = (134.9633964 + 477198.8675055 * T) % 360;
        const i = 180 - D
            - 6.289 * Math.sin(Mp * rad)
            + 2.100 * Math.sin(M * rad)
            - 1.274 * Math.sin((2 * D - Mp) * rad)
            - 0.658 * Math.sin(2 * D * rad)
            - 0.214 * Math.sin(2 * Mp * rad)
            - 0.110 * Math.sin(D * rad);
        const elongation = ((D % 360) + 360) % 360;
        return { angle: ((i % 360) + 360) % 360, waxing: elongation < 180 };
    },

    // Percent of the moon's disk that is lit (0-100)
    moonIllumination(date = new Date()) {
        const { angle } = this.moonPhaseAngle(date);
        return Math.round((1 + Math.cos(angle * Math.PI / 180)) / 2 * 100);
    },

    moonPhaseName(date = new Date()) {
        const pct = this.moonIllumination(date);
        const { waxing } = this.moonPhaseAngle(date);
        if (pct <= 2) return 'New Moon';
        if (pct >= 98) return 'Full Moon';
        if (pct >= 48 && pct <= 52) return waxing ? 'First Quarter' : 'Last Quarter';
        if (pct < 50) return waxing ? 'Waxing Crescent' : 'Waning Crescent';
        return waxing ? 'Waxing Gibbous' : 'Waning Gibbous';
    },

    // "YYYY-MM-DDTHH:mm" → "07:23 AM", the 12-hour format the dashboard pages display and parse
    to12Hour(localIso) {
        if (!localIso) return null;
        let h = parseInt(localIso.slice(11, 13), 10);
        const period = h >= 12 ? 'PM' : 'AM';
        h = h % 12 || 12;
        return `${String(h).padStart(2, '0')}:${localIso.slice(14, 16)} ${period}`;
    },

    // Apple requires the Apple Weather mark plus a link to its data sources wherever WeatherKit data is shown
    renderAttribution(container, attribution) {
        if (!container) return;
        if (!attribution) {
            container.innerHTML = '';
            return;
        }
        const logo = attribution.logoDark
            ? `<img src="${attribution.logoDark}" alt="${attribution.serviceName}" style="height: 1.2em; vertical-align: middle;">`
            : `<span>${attribution.serviceName}</span>`;
        container.innerHTML = `${logo} <a href="${attribution.url}" target="_blank" rel="noopener" `
            + 'onclick="event.stopPropagation()" style="color: #888; margin-left: 6px;">Other data sources</a>';
    }
};

if (typeof window !== 'undefined') {
    window.ForecastData = ForecastData;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = ForecastData;
}
