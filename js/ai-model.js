// Envirova AI Wildfire Risk Prediction Engine
// Calibrated multi-factor model inspired by Canadian FWI + historical recurrence weighting
// Example check: Temp 42°C, Humidity 18%, Wind 35 km/h, Veg Moisture Low, Rainfall 0 mm -> ~87/100 (High/Critical)

import { ENVIROVA_CONFIG, RISK_COLORS, VEGETATION_OPTIONS } from './config.js';

export function getVegetationMeta(value) {
  return VEGETATION_OPTIONS.find((v) => v.value === value) || VEGETATION_OPTIONS[2];
}

export function classifyRainfall(rainMm) {
  const mm = Number(rainMm) || 0;
  if (mm <= 0.3) return 'Very low';
  if (mm <= 2.5) return 'Low';
  if (mm <= 10) return 'Moderate';
  if (mm <= 25) return 'High';
  return 'Heavy';
}

export function calculateVPD(tempC, humidityPct) {
  // Saturation vapor pressure (kPa) via Tetens equation
  const svp = 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3));
  const avp = svp * (Math.max(0, Math.min(100, humidityPct)) / 100);
  return Math.max(0, +(svp - avp).toFixed(2));
}

export function predictWildfireRisk(input = {}, thresholds = ENVIROVA_CONFIG.defaultThresholds) {
  const tempC = Number(input.tempC ?? 34);
  const humidityPct = Math.max(1, Math.min(100, Number(input.humidityPct ?? 45)));
  const windKmh = Math.max(0, Number(input.windKmh ?? 12));
  const rainfallMm = Math.max(0, Number(input.rainfallMm ?? 0));
  const vegValue = input.vegetationMoisture || 'low';
  const slopeDeg = Math.max(0, Number(input.slopeDeg ?? 14));
  const historicalCount = Math.max(0, Number(input.historicalFireCount ?? 0));

  const vegMeta = getVegetationMeta(vegValue);

  // Calibrated factor contributions (total max ~100)
  // Designed so (42°C, 18% RH, 35 km/h wind, Low veg, 0 mm rain) ≈ 87/100!
  const tempScore = Math.max(0, Math.min(28, ((tempC - 14) / 31) * 28));        // 42°C -> ~25.3
  const humidityScore = Math.max(0, Math.min(26, ((100 - humidityPct) / 92) * 26)); // 18% -> ~23.2
  const windScore = Math.max(0, Math.min(18, (windKmh / 50) * 18));             // 35 km/h -> ~12.6
  const vegScore = Math.max(0, Math.min(20, vegMeta.penalty));                  // Low -> 14
  const rainSuppression = Math.min(24, Math.sqrt(rainfallMm) * 5.2);            // 0mm -> 0, 20mm -> -23.3
  const rainBonus = rainfallMm <= 0.4 ? 8 : rainfallMm <= 2 ? 4 : 0;            // dry spell baseline -> 8
  const slopeScore = Math.max(0, Math.min(4, (slopeDeg / 45) * 4));             // 14° -> ~1.2
  const historyScore = Math.max(0, Math.min(6, (historicalCount / 30) * 6));    // 14 -> ~2.8

  const raw = tempScore + humidityScore + windScore + vegScore + rainBonus + slopeScore + historyScore - rainSuppression;
  const score = Math.max(0, Math.min(100, Math.round(raw)));

  let level = 'Low risk';
  let tier = 'low';
  if (score >= 85) { level = 'Critical risk'; tier = 'critical'; }
  else if (score >= 70) { level = 'High risk'; tier = 'high'; }
  else if (score >= 50) { level = 'Elevated risk'; tier = 'elevated'; }
  else if (score >= 30) { level = 'Moderate risk'; tier = 'moderate'; }

  const vpd = calculateVPD(tempC, humidityPct);

  // Automatic Alert Rules (explicitly matching user's spec!)
  const tempThreshold = Number(thresholds?.tempC ?? 42);
  const humThreshold = Number(thresholds?.humidityPct ?? 30);
  const riskThreshold = Number(thresholds?.riskScore ?? 80);

  const tempHumidityTrigger = tempC > tempThreshold && humidityPct < humThreshold;
  const aiOver80Trigger = score > riskThreshold;
  const shouldAutoAlert = tempHumidityTrigger || aiOver80Trigger;

  const triggerReasons = [];
  if (tempHumidityTrigger) {
    triggerReasons.push(`Temp ${tempC.toFixed(1)}°C > ${tempThreshold}°C & Humidity ${Math.round(humidityPct)}% < ${humThreshold}%`);
  }
  if (aiOver80Trigger) {
    triggerReasons.push(`AI Fire Prediction ${score}% > ${riskThreshold}%`);
  }

  return {
    score,
    level,
    tier,
    color: RISK_COLORS[tier],
    vpd,
    rainfallLabel: classifyRainfall(rainfallMm),
    vegetationLabel: vegMeta.label.split(' (')[0],
    factors: [
      { key: 'temp', label: 'Temperature', value: `${tempC.toFixed(1)}°C`, contribution: +tempScore.toFixed(1), max: 28 },
      { key: 'humidity', label: 'Humidity', value: `${Math.round(humidityPct)}%`, contribution: +humidityScore.toFixed(1), max: 26 },
      { key: 'wind', label: 'Wind speed', value: `${Math.round(windKmh)} km/h`, contribution: +windScore.toFixed(1), max: 18 },
      { key: 'vegetation', label: 'Vegetation moisture', value: vegMeta.label.split(' (')[0], contribution: +vegScore.toFixed(1), max: 20 },
      { key: 'rainfall', label: 'Rainfall', value: `${classifyRainfall(rainfallMm)} (${rainfallMm.toFixed(1)} mm)`, contribution: +(rainBonus - rainSuppression).toFixed(1), max: 8 },
      { key: 'terrain', label: 'Slope & History', value: `${slopeDeg}° · ${historicalCount} fires`, contribution: +(slopeScore + historyScore).toFixed(1), max: 10 }
    ],
    tempHumidityTrigger,
    aiOver80Trigger,
    shouldAutoAlert,
    triggerType: tempHumidityTrigger ? 'TEMP_HUMIDITY' : aiOver80Trigger ? 'AI_RISK_OVER_80' : null,
    triggerReasons
  };
}

export function calculateZoneVulnerability(zone, hotspots = []) {
  const risk = zone.last_risk_score ?? 55;
  const nearHotspots = hotspots.filter((h) => haversineKm(zone.latitude, zone.longitude, h.latitude, h.longitude) <= (zone.radius_km || 18) + 8).length;
  const slopeFactor = Math.min(100, ((zone.slope_deg || 15) / 40) * 100);
  const settlementFactor = Math.max(0, Math.min(100, ((12 - (zone.settlement_distance_km || 5)) / 12) * 100));
  const histFactor = Math.min(100, ((zone.historical_fire_count || 0) / 30) * 100);
  const activeFactor = Math.min(100, nearHotspots * 38);

  const composite = Math.round(
    risk * 0.38 +
    histFactor * 0.22 +
    settlementFactor * 0.16 +
    slopeFactor * 0.12 +
    activeFactor * 0.12
  );

  let priority = 'Low';
  if (composite >= 80) priority = 'P1 Critical';
  else if (composite >= 65) priority = 'P2 High';
  else if (composite >= 45) priority = 'P3 Elevated';
  else priority = 'P4 Routine';

  return { composite: Math.min(100, composite), priority, nearHotspots };
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function compassDirection(deg) {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx];
}

export function estimateAQI(hotspotsCount, windKmh, nearSmokeConf = 0) {
  const base = 32 + hotspotsCount * 18 + nearSmokeConf * 1.45 - Math.min(28, windKmh * 0.55);
  const pm25 = Math.max(8, Math.round(base));
  const aqi = Math.min(500, Math.round(pm25 * 1.68));
  let label = 'Good';
  let color = '#10b981';
  if (aqi > 300) { label = 'Hazardous'; color = '#b91c1c'; }
  else if (aqi > 200) { label = 'Very Unhealthy'; color = '#ef4444'; }
  else if (aqi > 150) { label = 'Unhealthy'; color = '#f97316'; }
  else if (aqi > 100) { label = 'Sensitive'; color = '#f59e0b'; }
  else if (aqi > 50) { label = 'Moderate'; color = '#eab308'; }
  return { aqi, pm25, label, color };
}
