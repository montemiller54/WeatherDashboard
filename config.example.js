/**
 * Configuration template for Weather Dashboard
 *
 * Copy this file to config.js and fill in your own API keys.
 * config.js is gitignored and must never be committed.
 */

const CONFIG = {
    // Weather.com API key (for PWS observations and forecasts)
    WEATHER_COM_API_KEY: "YOUR_WEATHER_COM_API_KEY",

    // WeatherKit relay (AWS Lambda function URL). Leave empty to use Open-Meteo/NWS only.
    // For local testing, run relay/local-server.js and use http://localhost:8787
    WEATHER_RELAY_URL: "",

    // Visual Crossing API key (for historical climate normals)
    VISUAL_CROSSING_API_KEY: "YOUR_VISUAL_CROSSING_API_KEY",

    // Weather station ID
    STATION_ID: "KIAEARLH10", // Des Moines, IA

    // Location geocode (latitude, longitude)
    GEOCODE: "41.47,-94.02" // Des Moines, IA
};
