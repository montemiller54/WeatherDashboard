# WeatherKit relay

AWS Lambda (Node.js 22, function URL) that signs Apple WeatherKit REST requests with the
private key, so the key never reaches the browser. It returns 8 days of hourly data, daily
sun/moon data and current conditions in US units for the dashboard pages
(see `forecastData.js`).

```
GET <function-url>?lat=41.47&lon=-94.02&tz=America/Chicago&include=forecast|current|all&day=YYYY-MM-DD
```

Only origins listed in `ALLOWED_ORIGINS` are served. An isolated 0% hour between two
non-zero hours of chance of precipitation is replaced with the neighbors' average.

## Configuration

| Variable | Purpose |
|---|---|
| `WK_TEAM_ID` | Apple Developer Team ID |
| `WK_KEY_ID` | WeatherKit key ID |
| `WK_SERVICE_ID` | Services ID, e.g. `com.example.weatherdashboard` |
| `WK_PRIVATE_KEY_PARAM` | SSM Parameter Store SecureString holding the `.p8` contents |
| `ALLOWED_ORIGINS` | Comma-separated site origins, e.g. `https://main.xxxx.amplifyapp.com,http://localhost:8080` |

The dashboard finds the relay through `WEATHER_RELAY_URL` in `config.js` (set from the
Amplify environment variable of the same name). When it's empty or the relay fails, the
pages fall back to Open-Meteo and the NWS.

## Local testing

Keep the `.p8` file outside the repo (e.g. `~/.weatherkit/`).

```bash
WK_PRIVATE_KEY_FILE=~/.weatherkit/AuthKey_XXXXXXXXXX.p8 \
WK_TEAM_ID=XXXXXXXXXX WK_KEY_ID=XXXXXXXXXX WK_SERVICE_ID=com.example.weatherdashboard \
node relay/local-server.js          # serves http://localhost:8787

npm run serve                       # dashboard at http://localhost:8080
```

Set `WEATHER_RELAY_URL: "http://localhost:8787"` in your local `config.js`.

Unit tests: `npx jest tests/unit/relay.test.js`

## Deployment (AWS, us-east-1)

| Resource | Name |
|---|---|
| Lambda function | `weatherdashboard-relay` (Node.js 22, 256 MB, 10 s timeout) |
| Function URL | auth `NONE`; CORS handled in code via `ALLOWED_ORIGINS` |
| IAM role | `weatherdashboard-relay-role` (basic logging + `ssm:GetParameter` on the key only) |
| SSM parameter | `/weatherdashboard/weatherkit-private-key` (SecureString) |
| Amplify env var | `WEATHER_RELAY_URL` = the function URL |

Update the code after changing `index.js`:

```bash
zip -j /tmp/relay.zip relay/index.js
aws lambda update-function-code --function-name weatherdashboard-relay \
    --zip-file fileb:///tmp/relay.zip --profile weather --region us-east-1
```

Add a site origin (e.g. a custom domain) by updating `ALLOWED_ORIGINS` with
`aws lambda update-function-configuration --environment ...`; that call replaces all
variables, so include the existing ones.
