// BasicChartScript.js

document.addEventListener('DOMContentLoaded', async function () {
    // Get the canvas context
    const ctx = document.getElementById('myLineChart').getContext('2d');

    // Calculate font scale factor based on viewport height
    const fontScaleFactor = window.innerHeight / 500;
    const axisTitleFontSize = Math.max(12, Math.min(20, 20 * fontScaleFactor * 0.5));
    const axisTickFontSize = Math.max(10, Math.min(14, 14 * fontScaleFactor * 0.5));

    const forecast = await ForecastData.load();
    const { timeValues, tempFValues, probPrecipValues, precipTypes, isDayValues, dailyMax, dailyMin, dailyPrecip, dailyTime, iconCodes } = forecast;
    ForecastData.renderAttribution(document.getElementById('chart-attribution'), forecast.attribution);

    // Export daily data globally so other components can use it
    window.chartDailyData = {
        dailyMax: dailyMax,
        dailyMin: dailyMin,
        dailyTime: dailyTime,
        dailyPrecip: dailyPrecip,
        weatherCodes: iconCodes
    };
    // Dispatch event to notify other components that data is ready
    window.dispatchEvent(new CustomEvent('chartDataReady'));

    const daySummaries = document.querySelectorAll('.day-summary');

    for (let i = 0; i < daySummaries.length; i++) {
        const date = luxon.DateTime.fromISO(dailyTime[i]).toFormat('ccc d');
        const high = Math.round(dailyMax[i]);
        const low = Math.round(dailyMin[i]);
        const precipRaw = dailyPrecip[i];
        const precip = precipRaw === 0 ? '0' : precipRaw.toFixed(2);

        // TWC icon codes for every day (Weather.com for days 0-4, WeatherKit or Open-Meteo after)
        let iconCode = iconCodes[i] ?? 34;
        
        // Fallback for missing icon files - map to similar icons that exist.
        // Codes 1 & 2 (hurricane/tropical storm) have no file → use 04 (thunderstorms).
        // Code 45 (thundershowers) has no file → use 47.
        const iconFallbacks = {
            1:  4,   // Tropical Storm / Hurricane → Thunderstorms
            2:  3,   // Hurricane → Severe Thunderstorms
            8: 10,   // Freezing Drizzle → Freezing Rain
            9: 11,   // Drizzle → Light Rain
            18: 14,  // Sleet → Snow
            20: 26,  // Fog → Cloudy
            45: 47,  // Thundershowers → Scattered Thunderstorms
        };
        if (iconFallbacks[iconCode] !== undefined) {
            iconCode = iconFallbacks[iconCode];
        }

        // All icon files use 2-digit zero-padded names (icon_00.png … icon_47.png).
        const paddedCode = String(iconCode).padStart(2, '0');
        const iconFile = `TWC-icons/icon_${paddedCode}.png`;

        daySummaries[i].innerHTML = `
        <div style="font-size: 1.5vh; color: #a3a3a3;">${date}</div>
<img src="${iconFile}" alt="weather icon" onerror="this.src='TWC-icons/icon_34.png'" style="width: 6vh; height: auto;">
<div style="font-size: 1.8vh;">
    <span style="color:red;">${high}°</span>
    <span style="color:gray;"> | </span>
    <span style="color:rgba(75, 75, 255, 1);">${low}°</span>
</div>

        <div style="font-size: 1.5vh; color: rgba(150, 150, 230, 1);">${precip} in</div>
    `;
    }


    // Dynamic temperature axis bounds so the plotted line fills the chart
    // area instead of being squashed by the 32° freezing-line annotation.
    // Round outward to the nearest 10° to keep tick spacing clean.
    const validTemps = tempFValues.filter(v => v != null && !Number.isNaN(v));
    const tempMinRaw = Math.min(...validTemps);
    const tempMaxRaw = Math.max(...validTemps);
    const tempAxisMin = Math.floor(tempMinRaw / 10) * 10;
    const tempAxisMax = Math.ceil(tempMaxRaw / 10) * 10;

    // Convert data into { x, y } pairs
    const precipDataset = timeValues.map((ts, i) => ({
        x: ts,
        y: probPrecipValues[i]  // hourly chance of precip (%): Apple timing scaled to NWS/NBM likelihood
    }));

    const tempDataset = timeValues.map((ts, i) => ({
        x: ts,
        y: tempFValues[i]  // ← hourly temperature values (°F)
    }));

    const isdayDataset = timeValues.map((ts, i) => ({
        x: ts,
        y: isDayValues[i]       // ← 1 = daytime, 0 = night
    }));

    // Current time for "now" line
    const nowTime = luxon.DateTime.now().setZone('local').toISO();

    // Uniform 24h-per-day axis: end at midnight after the last day, not the last hourly
    // point (23:00), so chart day columns match the equal-width header boxes
    const xAxisMin = luxon.DateTime.fromISO(dailyTime[0]).toISO();
    const xAxisMax = luxon.DateTime.fromISO(dailyTime[dailyTime.length - 1]).plus({ days: 1 }).toISO();

    // Keeps the day-summary header aligned with the plot area on every layout pass
    const alignDaySummaryPlugin = {
        id: 'alignDaySummary',
        afterLayout(chart) {
            const area = chart.chartArea;
            const inner = document.querySelector('.day-summary-inner');
            if (area && inner) {
                inner.style.marginLeft = area.left + 'px';
                inner.style.marginRight = (chart.canvas.offsetWidth - area.right) + 'px';
            }
        }
    };

    //added this to force it to draw a line on the right side of the chart
    Chart.register({
        id: 'rightBorderLine',
        afterDraw(chart) {
            const ctx = chart.ctx;
            const chartArea = chart.chartArea;

            ctx.save();
            ctx.beginPath();
            ctx.moveTo(chartArea.right, chartArea.top);
            ctx.lineTo(chartArea.right, chartArea.bottom);
            ctx.lineWidth = 1;
            ctx.strokeStyle = '#555555'; // ← match your grid color
            ctx.stroke();
            ctx.restore();
        }
    });


    const myLineChart = new Chart(ctx, {
        type: 'line',
        plugins: [alignDaySummaryPlugin],
        data: {
            datasets: [
                /* is_day shading first (back) */
                {
                    data: isdayDataset,
                    borderWidth: 0,
                    pointRadius: 0,
                    borderColor: 'rgba(0, 0, 0, 1)',
                    backgroundColor: 'rgba(255, 255, 255, .08)',
                    fill: true,
                    yAxisID: 'y-axis-3',
                    order: 0
                },

                /* precipitation second (middle layer) */
                {
                    label: 'Chance of Precip',
                    data: precipDataset,
                    backgroundColor: 'rgba(68, 136, 255, 0.4)',
                    borderColor: 'rgba(68, 136, 255, 0.1)',
                    // Rain blue, snow purple, mixed blue-purple
                    segment: {
                        backgroundColor: c => ForecastData.precipColor(precipTypes[c.p1DataIndex], 0.4),
                        borderColor: c => ForecastData.precipColor(precipTypes[c.p1DataIndex], 0.1)
                    },
                    fill: true,
                    yAxisID: 'y-axis-2',
                    tension: 0.4,
                    cubicInterpolationMode: 'monotone',
                    order: 1
                },

                /* temperature last (front) */
                {
                    label: 'Temperature',
                    data: tempDataset,
                    borderColor: 'rgba(175, 17, 46, 1)',
                    yAxisID: 'y-axis-1',
                    tension: 0.4,
                    cubicInterpolationMode: 'monotone',
                    order: 2
                }
            ]
        },
        options: {
            font: {
                family: 'Calibri, sans-serif'
            },
            scales: {
                x: {
                    type: 'time',
                    min: xAxisMin,
                    max: xAxisMax,
                    time: {
                        unit: 'day',
                        tooltipFormat: 'ccc ha',
                    },
                    ticks: {
                        display: false,
                    },
                    grid: {
                        color: '#555555', // dark grey
                        borderColor: '#555555',
                        drawBorder: true,
                        drawTicks: true
                    },
                    position: 'top',
                },
                'y-axis-1': {
                    position: 'left',
                    min: tempAxisMin,
                    max: tempAxisMax,
                    title: {
                        display: true,
                        text: 'Temperature',
                        color: 'red',
                        font: {
                            size: axisTitleFontSize
                        }
                    },
                    grid: {
                        color: '#555555', // dark grey
                    },
                    ticks: {
                        color: 'red',
                        stepSize: 10,
                        font: {
                            size: axisTickFontSize
                        },
                        callback: function(value) {
                            return value + '°';
                        }
                    },
                },

                'y-axis-2': {
                    beginAtZero: true,
                    position: 'right',
                    min: 0,
                    max: 100,
                    title: {
                        display: true,
                        text: 'Chance of Precip (%)',
                        color: 'rgba(68, 136, 255, 1)',
                        font: {
                            size: axisTitleFontSize
                        }
                    },
                    grid: {
                        drawOnChartArea: false
                    },
                    ticks: {
                        color: 'rgba(68, 136, 255, 1)',
                        stepSize: 20,
                        font: {
                            size: axisTickFontSize
                        },
                        callback: function(value) {
                            return value + '%';
                        }
                    }
                },



                'y-axis-3': {
                    beginAtZero: true,
                    position: 'right',
                    min: 0,
                    max: 1,
                    title: {
                        display: false,
                        text: 'Chance of Precip (%)',
                        color: 'white',
                    },
                    grid: {
                        drawOnChartArea: false,
                    },
                    ticks: {
                        display: false, // 👈 Hides the numbers
                    },
                },
            },
            plugins: {
                annotation: {
                    annotations: {
                        freezingLine: {
                            type: 'line',
                            yMin: 32,
                            yMax: 32,
                            yScaleID: 'y-axis-1',
                            borderColor: 'white',
                            borderWidth: 1,
                            borderDash: [5, 5],
                            drawTime: 'beforeDatasetsDraw'
                        },
                        nowLine: {
                            type: 'line',
                            xMin: nowTime,
                            xMax: nowTime,
                            borderColor: 'rgba(255, 255, 255, 0.8)',
                            borderWidth: 2,
                            drawTime: 'afterDatasetsDraw'
                        }
                    }
                },
                legend: {
                    display: false,
                    position: 'top',
                    labels: {
                        color: 'white',
                    },
                },
                title: {
                    display: false,
                    text: '8 Day Forecast',
                    color: 'white',
                },
            },
            elements: {
                point: {
                    radius: 0,
                },
            },
            maintainAspectRatio: false,
            responsive: true,
            layout: {
                padding: {
                    top: 0,
                    right: 20,
                    bottom: 20,
                    left: 20,
                },
            },
        }
    });
});

