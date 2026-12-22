// Live GPS Weather, Accurate Place Search, Soil Moisture, 24h Hourly & 7-Day Forecast via Open-Meteo
// Zero API key needed · Includes graceful cached/simulated fallback when offline

import { predictWildfireRisk, calculateVPD } from './ai-model.js';

const WEATHER_CACHE_KEY = 'envirova_weather_cache_v3';

function readCache() {
  try { return JSON.parse(localStorage.getItem(WEATHER_CACHE_KEY) || '{}'); }
  catch { return {}; }
}

function writeCache(cache) {
  try { localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(cache)); }
  catch {}
}

export function describeWeatherCode(code) {
  const c = Number(code);
  const map = {
    0: { label: 'Clear & Sunny', emoji: '☀️' },
    1: { label: 'Mostly Clear', emoji: '🌤️' },
    2: { label: 'Partly Cloudy', emoji: '⛅' },
    3: { label: 'Overcast Clouds', emoji: '☁️' },
    45: { label: 'Foggy', emoji: '🌫️' },
    48: { label: 'Depositing Rime Fog', emoji: '🌫️' },
    51: { label: 'Light Drizzle', emoji: '🌦️' },
    53: { label: 'Moderate Drizzle', emoji: '🌦️' },
    55: { label: 'Dense Drizzle', emoji: '🌧️' },
    61: { label: 'Light Rain', emoji: '🌦️' },
    63: { label: 'Moderate Rain', emoji: '🌧️' },
    65: { label: 'Heavy Rain', emoji: '🌧️' },
    71: { label: 'Light Snow', emoji: '🌨️' },
    73: { label: 'Moderate Snow', emoji: '🌨️' },
    75: { label: 'Heavy Snow', emoji: '❄️' },
    80: { label: 'Light Showers', emoji: '🌦️' },
    81: { label: 'Rain Showers', emoji: '🌧️' },
    82: { label: 'Heavy Showers', emoji: '⛈️' },
    95: { label: 'Thunderstorm', emoji: '⛈️' },
    96: { label: 'Storm with Hail', emoji: '⛈️' },
    99: { label: 'Severe Thunderstorm', emoji: '⛈️' }
  };
  return map[c] || { label: 'Clear / Fair', emoji: '🌤️' };
}

export function classifySoilMoisture(moisturePct) {
  const m = Number(moisturePct ?? 30);
  if (m < 14) return { tier: 'very_low', label: 'Very Dry (Parched)', color: '#ef4444' };
  if (m < 24) return { tier: 'low', label: 'Low (Dry Fuel)', color: '#f97316' };
  if (m < 38) return { tier: 'moderate', label: 'Moderate (Balanced)', color: '#eab308' };
  return { tier: 'high', label: 'High (Moist Soil)', color: '#10b981' };
}

export function friendlyAdvice({ tempC, humidityPct, soilMoisturePct, windKmh, rainfallMm, riskScore }) {
  if (tempC > 42 && humidityPct < 30) {
    return '🚨 Extreme heat and very dry air right now! Auto-alert rules are triggered. Avoid outdoor burning, stay hydrated, and alert forest officers immediately.';
  }
  if (riskScore > 80) {
    return '⚠️ High wildfire danger right now. Dry vegetation and warm winds mean a small spark could spread quickly — keep patrol teams ready.';
  }
  if (rainfallMm >= 2) {
    return '🌧️ Active rainfall is cooling the area and soaking dry leaves, naturally lowering wildfire risk. Stay safe on slippery forest roads.';
  }
  if (tempC >= 35) {
    return '🔥 It feels quite hot outside. Drink plenty of water, keep an eye on afternoon wind gusts, and avoid parking over dry grass.';
  }
  if (soilMoisturePct >= 38 && humidityPct >= 55) {
    return '🌿 Comfortable weather with healthy moisture in the air and soil. Wildfire risk is low — great conditions for routine monitoring.';
  }
  if (windKmh >= 28) {
    return '💨 Breezy conditions today. Even moderate temperatures can help embers travel faster, so double-check ridge viewpoints.';
  }
  return '😊 Pleasant and stable conditions right now. Keep monitoring humidity and soil moisture through the warmest afternoon hours.';
}

export async function searchPlaces(query) {
  const q = String(query || '').trim();
  if (q.length < 2 || !navigator.onLine) return [];
  try {
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.searchParams.set('name', q);
    url.searchParams.set('count', '6');
    url.searchParams.set('language', 'en');
    url.searchParams.set('format', 'json');
    const res = await fetch(url.toString());
    if (!res.ok) return [];
    const data = await res.json();
    return (data.results || []).map((r) => ({
      name: r.name,
      admin: [r.admin1, r.country].filter(Boolean).join(', '),
      fullLabel: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
      lat: +Number(r.latitude).toFixed(5),
      lng: +Number(r.longitude).toFixed(5),
      elevation: r.elevation ?? null,
      timezone: r.timezone || 'auto'
    }));
  } catch {
    return [];
  }
}

export async function fetchLiveWeather(lat, lng, options = {}) {
  const cacheKey = `${Number(lat).toFixed(2)},${Number(lng).toFixed(2)}`;
  const cache = readCache();

  if (!options.forceOffline && navigator.onLine) {
    try {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.searchParams.set('latitude', Number(lat).toFixed(4));
      url.searchParams.set('longitude', Number(lng).toFixed(4));
      url.searchParams.set(
        'current',
        'temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,vapor_pressure_deficit,precipitation,weather_code,cloud_cover,surface_pressure,wind_speed_10m,wind_direction_10m,is_day'
      );
      url.searchParams.set(
        'hourly',
        'temperature_2m,relative_humidity_2m,precipitation_probability,uv_index,soil_moisture_0_to_1cm,soil_moisture_1_to_3cm,soil_moisture_3_to_9cm'
      );
      url.searchParams.set(
        'daily',
        'temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,relative_humidity_2m_min,sunrise,sunset,uv_index_max'
      );
      url.searchParams.set('forecast_days', '7');
      url.searchParams.set('timezone', 'auto');

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8500);
      const res = await fetch(url.toString(), { signal: controller.signal });
      clearTimeout(timeout);

      if (!res.ok) throw new Error(`Weather API ${res.status}`);
      const data = await res.json();

      const current = data.current || {};
      const hourly = data.hourly || {};
      const daily = data.daily || {};

      // Current hour index
      const curTimePrefix = String(current.time || '').slice(0, 13);
      let hIdx = (hourly.time || []).findIndex((t) => String(t).slice(0, 13) === curTimePrefix);
      if (hIdx < 0) hIdx = 0;

      const sm0 = Number(hourly.soil_moisture_0_to_1cm?.[hIdx]);
      const sm1 = Number(hourly.soil_moisture_1_to_3cm?.[hIdx]);
      const sm3 = Number(hourly.soil_moisture_3_to_9cm?.[hIdx]);
      const validSm = [sm0, sm1, sm3].filter((v) => Number.isFinite(v) && v >= 0);
      const rawSm = validSm.length ? validSm.reduce((a, b) => a + b, 0) / validSm.length : NaN;

      const tempC = +Number(current.temperature_2m ?? 32).toFixed(1);
      const feelsLikeC = +Number(current.apparent_temperature ?? tempC).toFixed(1);
      const humidityPct = Math.round(Number(current.relative_humidity_2m ?? 40));
      const rainMm = +Number(current.precipitation ?? 0).toFixed(1);
      const cloudCoverPct = Math.round(Number(current.cloud_cover ?? 0));
      const pressureHpa = Math.round(Number(current.surface_pressure ?? 1012));
      const uvIndex = +Number(hourly.uv_index?.[hIdx] ?? daily.uv_index_max?.[0] ?? 0).toFixed(1);
      const weatherMeta = describeWeatherCode(current.weather_code);

      const soilMoisturePct = Number.isFinite(rawSm)
        ? Math.max(4, Math.min(98, Math.round(rawSm * 100)))
        : Math.max(8, Math.min(92, Math.round(humidityPct * 0.52 + rainMm * 2.4)));
      const soilMeta = classifySoilMoisture(soilMoisturePct);

      const vpdKpa = Number.isFinite(Number(current.vapor_pressure_deficit))
        ? +Number(current.vapor_pressure_deficit).toFixed(2)
        : calculateVPD(tempC, humidityPct);

      const dewPointC = Number.isFinite(Number(current.dew_point_2m))
        ? +Number(current.dew_point_2m).toFixed(1)
        : +(tempC - (100 - humidityPct) / 5).toFixed(1);

      const vegTier = options.vegetationMoisture || soilMeta.tier;

      // Next 24 hours outlook
      const hourly24 = (hourly.time || []).slice(hIdx, hIdx + 24).map((t, i) => ({
        time: String(t).slice(11, 16),
        tempC: +Number(hourly.temperature_2m?.[hIdx + i] ?? tempC).toFixed(1),
        humidityPct: Math.round(Number(hourly.relative_humidity_2m?.[hIdx + i] ?? humidityPct)),
        rainProb: Math.round(Number(hourly.precipitation_probability?.[hIdx + i] ?? 0))
      }));

      const forecast = (daily.time || []).map((date, idx) => {
        const tempMax = Number(daily.temperature_2m_max?.[idx] ?? 34);
        const tempMin = Number(daily.temperature_2m_min?.[idx] ?? tempMax - 8);
        const dayRainMm = Number(daily.precipitation_sum?.[idx] ?? 0);
        const rainProb = Number(daily.precipitation_probability_max?.[idx] ?? 0);
        const windMax = Number(daily.wind_speed_10m_max?.[idx] ?? 18);
        const humMin = Number(daily.relative_humidity_2m_min?.[idx] ?? 34);
        const pred = predictWildfireRisk({
          tempC: tempMax,
          humidityPct: humMin,
          windKmh: windMax,
          rainfallMm: dayRainMm,
          vegetationMoisture: vegTier,
          historicalFireCount: options.historicalFireCount || 12
        });
        return {
          date,
          label: new Date(date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }),
          tempMax: +tempMax.toFixed(1),
          tempMin: +tempMin.toFixed(1),
          rainMm: +dayRainMm.toFixed(1),
          rainProb: Math.round(rainProb),
          windMax: Math.round(windMax),
          humMin: Math.round(humMin),
          riskScore: pred.score,
          riskLevel: pred.level
        };
      });

      const normalized = {
        source: 'live_open_meteo',
        fetchedAt: new Date().toISOString(),
        timezone: data.timezone || 'auto',
        elevationM: data.elevation != null ? Math.round(Number(data.elevation)) : null,
        localTime: current.time ? String(current.time).replace('T', ' ') : null,
        tempC,
        feelsLikeC,
        todayHighC: forecast[0]?.tempMax ?? tempC,
        todayLowC: forecast[0]?.tempMin ?? +(tempC - 6).toFixed(1),
        sunrise: daily.sunrise?.[0] ? String(daily.sunrise[0]).slice(11, 16) : '--',
        sunset: daily.sunset?.[0] ? String(daily.sunset[0]).slice(11, 16) : '--',
        condition: weatherMeta.label,
        conditionEmoji: weatherMeta.emoji,
        cloudCoverPct,
        pressureHpa,
        uvIndex,
        humidityPct,
        dewPointC,
        vpdKpa,
        soilMoisturePct,
        soilMoistureRaw: Number.isFinite(rawSm) ? +rawSm.toFixed(3) : null,
        moistureTier: soilMeta.tier,
        moistureLabel: soilMeta.label,
        moistureColor: soilMeta.color,
        windKmh: Math.round(Number(current.wind_speed_10m ?? 14)),
        windDirDeg: Math.round(Number(current.wind_direction_10m ?? 240)),
        rainfallMm: rainMm,
        hourly24,
        forecast
      };

      cache[cacheKey] = normalized;
      writeCache(cache);
      return normalized;
    } catch {
      // fall through to cached / synthesized fallback
    }
  }

  if (cache[cacheKey]) {
    return { ...cache[cacheKey], source: 'cached' };
  }

  // Deterministic realistic fallback when offline
  const absLat = Math.abs(Number(lat) || 12);
  const baseTemp = absLat < 20 ? 37.2 : absLat < 40 ? 34.8 : 26.4;
  const baseHum = absLat < 25 ? 29 : 35;
  const soilMoisturePct = Math.max(10, Math.round(baseHum * 0.65));
  const soilMeta = classifySoilMoisture(soilMoisturePct);
  const today = new Date();
  const hourly24 = Array.from({ length: 24 }, (_, i) => ({
    time: `${String((today.getHours() + i) % 24).padStart(2, '0')}:00`,
    tempC: +(baseTemp - Math.cos((i / 24) * Math.PI * 2) * 4.2).toFixed(1),
    humidityPct: Math.min(88, Math.max(18, Math.round(baseHum + Math.cos((i / 24) * Math.PI * 2) * 14))),
    rainProb: i > 14 ? 22 : 5
  }));
  const forecast = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today.getTime() + i * 86400000);
    const rainPattern = [0.2, 0.0, 1.4, 8.6, 14.2, 4.5, 0.8][i];
    const t = +(baseTemp - rainPattern * 0.45 + (i % 2 ? 1.2 : -0.6)).toFixed(1);
    const h = Math.min(82, Math.max(18, Math.round(baseHum + rainPattern * 2.8)));
    const w = Math.max(8, Math.round(28 - rainPattern * 0.8 + (i === 1 ? 7 : 0)));
    const pred = predictWildfireRisk({
      tempC: t,
      humidityPct: h,
      windKmh: w,
      rainfallMm: rainPattern,
      vegetationMoisture: options.vegetationMoisture || soilMeta.tier
    });
    return {
      date: d.toISOString().slice(0, 10),
      label: d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }),
      tempMax: t,
      tempMin: +(t - 8.5).toFixed(1),
      rainMm: rainPattern,
      rainProb: Math.min(95, Math.round(rainPattern > 0 ? 25 + rainPattern * 5 : 8)),
      windMax: w,
      humMin: h,
      riskScore: pred.score,
      riskLevel: pred.level
    };
  });

  return {
    source: 'simulated_offline',
    fetchedAt: new Date().toISOString(),
    timezone: 'local',
    elevationM: null,
    localTime: null,
    tempC: baseTemp,
    feelsLikeC: +(baseTemp + 1.4).toFixed(1),
    todayHighC: forecast[0].tempMax,
    todayLowC: forecast[0].tempMin,
    sunrise: '06:15',
    sunset: '18:20',
    condition: 'Partly Cloudy (Offline)',
    conditionEmoji: '⛅',
    cloudCoverPct: 32,
    pressureHpa: 1012,
    uvIndex: 6.2,
    humidityPct: baseHum,
    dewPointC: +(baseTemp - (100 - baseHum) / 5).toFixed(1),
    vpdKpa: calculateVPD(baseTemp, baseHum),
    soilMoisturePct,
    soilMoistureRaw: +(soilMoisturePct / 100).toFixed(3),
    moistureTier: soilMeta.tier,
    moistureLabel: soilMeta.label,
    moistureColor: soilMeta.color,
    windKmh: 24,
    windDirDeg: 250,
    rainfallMm: 0.2,
    hourly24,
    forecast
  };
}
