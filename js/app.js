// ENVIROVA — Main Application Orchestrator
import { ENVIROVA_CONFIG, REGIONS, EMERGENCY_CHECKLIST } from './config.js';
import {
  predictWildfireRisk,
  calculateZoneVulnerability,
  compassDirection,
  estimateAQI,
  haversineKm
} from './ai-model.js';
import { fetchLiveWeather, searchPlaces, friendlyAdvice } from './weather.js';
import { fetchNasaLiveWildfires, fetchLiveAirQuality } from './realtime.js';
import { fetchAllTables, insertRow, updateRow, deleteRow, subscribeToEnvirovaChanges } from './supabase.js';
import { EnvirovaMap } from './map.js';
import { computeSafeRoute } from './routing.js';
import { WatchtowerFeedSimulator, analyzeImageForSmoke } from './smoke.js';
import { renderHourlyTempChart, renderRainfallChart, renderHistoricalYearChart, renderHistoricalCauseChart } from './charts.js';
import {
  registerServiceWorker,
  requestBrowserNotificationPermission,
  sendLocalNotification,
  buildSmsHref,
  downloadBeaconPayload,
  dispatchAlertViaServer,
  getCurrentGPS,
  reverseGeocodePlace,
  enqueueOfflineAlert,
  getOfflineQueue,
  saveOfflineQueue,
  playAlertChime
} from './offline.js';

const VIEW_META = {
  command: ['Command Map & AI Risk', 'Live satellite fire hotspots, thermal risk heatmap & automated GPS monitoring'],
  'gps-alerts': ['GPS Monitor & AI Auto-Alert', 'Auto-alerts stored numbers when Temp > 42°C & RH < 30% OR AI Fire Risk > 80%'],
  satellite: ['Satellite Fire Detection', 'VIIRS & MODIS thermal hotspot anomalies synced with Supabase'],
  spread: ['Fire Spread Simulation', 'Wind-driven elliptical spread projections over your active forest zone'],
  smoke: ['Smoke Detection Studio', 'Watchtower AI plume feed, live webcam & image smoke detector, IoT sensors'],
  rainfall: ['Rainfall Prediction & Fire Outlook', 'Live 7-day Open-Meteo rainfall analysis and projected fire-risk shift'],
  zones: ['Forest Zone Prioritisation', 'Composite vulnerability ranking across slope, history, settlements & alerts'],
  routes: ['Emergency Route Finder', 'A* safe corridor routing that avoids active fire hotspots & smoke plumes'],
  offline: ['Offline Emergency Alerts & SMS', 'Manage stored phone numbers, offline queue, SOS beacon & PWA sync'],
  history: ['Historical Fire Analysis', 'Recurring fire-prone locations, seasonal impact & CSV export']
};

const state = {
  view: 'command',
  regionCode: 'nilgiris',
  forestAreas: [],
  contacts: [],
  alerts: [],
  hotspots: [],
  smokeEvents: [],
  historicalFires: [],
  selectedZoneId: null,
  weatherData: null,
  laptopGps: null,
  activePlace: null,
  tempUnit: localStorage.getItem('envirova_unit') || 'C',
  liveSyncEnabled: true,
  liveCountdown: 60,
  nasaEvents: [],
  liveAqi: null,
  activityLog: [],
  realtimeConnected: false,
  forceOffline: false,
  checklistDone: {},
  autoAlertedKeys: new Set(),
  soundEnabled: true,
  spreadAnimTimer: null,
  webcamStream: null,
  webcamTimer: null
};

const map = new EnvirovaMap('envirovaMap');
let watchtower = null;

// ---------------- HELPERS ----------------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function isOffline() {
  return state.forceOffline || !navigator.onLine;
}

function getSelectedZone() {
  return state.forestAreas.find((z) => z.id === state.selectedZoneId)
    || state.forestAreas[0]
    || null;
}

function getActiveContacts() {
  return state.contacts.filter((c) => c.active !== false);
}

function toast(msg, type = 'info') {
  const stack = $('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 5200);
}

function timeAgo(ts) {
  if (!ts) return 'just now';
  const m = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function badgeClassForScore(score) {
  if (score >= 85) return 'tag-critical';
  if (score >= 70) return 'tag-high';
  if (score >= 45) return 'tag-moderate';
  return 'tag-low';
}

function openModal(id) { $(id)?.classList.add('open'); }
function closeModal(id) { $(id)?.classList.remove('open'); }

// ---------------- NAVIGATION ----------------
function switchView(viewId) {
  if (!VIEW_META[viewId]) return;
  state.view = viewId;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewId);
  });
  document.querySelectorAll('.view-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `view-${viewId}`);
  });
  $('viewTitle').textContent = VIEW_META[viewId][0];
  $('viewSubtitle').textContent = VIEW_META[viewId][1];
  $('sidebar').classList.remove('open');

  if (viewId === 'command') map.invalidate();
  if (viewId === 'rainfall') renderRainfallView();
  if (viewId === 'history') renderHistoryView();
  if (viewId === 'smoke' && watchtower) watchtower.start();
  if (viewId === 'spread') populateSpreadSelects();
  if (viewId === 'routes') populateRouteSelects();
}

// ---------------- AUTO-ALERT ENGINE ----------------
async function evaluateZoneAndAutoAlert(zone, weather, sourceLabel = 'Live GPS Check', forceSend = false) {
  if (!zone) return null;
  const activeContacts = getActiveContacts();
  const phones = activeContacts.map((c) => c.phone);
  const thrTemp = activeContacts[0]?.temp_threshold_c ?? ENVIROVA_CONFIG.defaultThresholds.tempC;
  const thrHum = activeContacts[0]?.humidity_threshold_pct ?? ENVIROVA_CONFIG.defaultThresholds.humidityPct;
  const thrRisk = activeContacts[0]?.risk_threshold_pct ?? ENVIROVA_CONFIG.defaultThresholds.riskScore;

  const pred = predictWildfireRisk(
    {
      tempC: weather.tempC,
      humidityPct: weather.humidityPct,
      windKmh: weather.windKmh,
      rainfallMm: weather.rainfallMm,
      vegetationMoisture: zone.vegetation_moisture || 'low',
      slopeDeg: zone.slope_deg || 15,
      historicalFireCount: zone.historical_fire_count || 10
    },
    { tempC: thrTemp, humidityPct: thrHum, riskScore: thrRisk }
  );

  // Update zone record in Supabase
  const patch = {
    last_temp_c: weather.tempC,
    last_humidity_pct: weather.humidityPct,
    last_wind_kmh: weather.windKmh,
    last_wind_dir_deg: weather.windDirDeg ?? 245,
    last_rainfall_mm: weather.rainfallMm,
    last_risk_score: pred.score,
    last_checked_at: new Date().toISOString()
  };
  const upd = await updateRow('envirova_forest_areas', zone.id, patch, isOffline());
  if (upd.data) {
    state.forestAreas = state.forestAreas.map((a) => (a.id === zone.id ? upd.data : a));
  } else {
    Object.assign(zone, patch);
  }

  // Trigger automatic alert when Temp > 42°C & RH < 30% OR AI Risk > 80%
  if (pred.shouldAutoAlert || forceSend) {
    const dedupeKey = `${zone.id}:${pred.triggerType || 'MANUAL'}:${Math.floor(Date.now() / 600000)}`;
    if (forceSend || !state.autoAlertedKeys.has(dedupeKey)) {
      state.autoAlertedKeys.add(dedupeKey);
      const reason = pred.triggerReasons.join(' | ') || `Manual/Test Risk Score ${pred.score}%`;
      const message =
        `AUTO ALERT [ENVIROVA]: ${reason} in ${zone.name} ` +
        `(${Number(zone.latitude).toFixed(4)}, ${Number(zone.longitude).toFixed(4)}). ` +
        `Temp: ${weather.tempC}°C, RH: ${weather.humidityPct}%, Wind: ${weather.windKmh} km/h, ` +
        `AI Risk: ${pred.score}/100. Inspect immediately.`;

      // Update top emergency banner
      $('autoAlertBannerText').textContent = `${zone.name} — ${reason}. ${phones.length ? `Ready for ${phones.length} stored number(s).` : 'Add your phone number in Offline Alerts to receive SMS.'}`;
      $('bannerSmsLink').href = buildSmsHref(phones, message);
      $('autoAlertBanner').classList.add('visible');
      playAlertChime(state.soundEnabled);
      sendLocalNotification('Envirova Fire Alert!', message);

      // Dispatch via Vercel serverless API (/api/send-alert) or queue offline
      const dispatch = await dispatchAlertViaServer(
        { phones, message, meta: { zone: zone.name, score: pred.score, sourceLabel } },
        isOffline()
      );

      const alertRow = {
        forest_area_id: String(zone.id).startsWith('local-') ? null : zone.id,
        forest_name: zone.name,
        trigger_type: pred.triggerType || 'AI_RISK_OVER_80',
        severity: pred.score >= 85 || pred.tempHumidityTrigger ? 'critical' : 'high',
        message,
        recipient_phones: phones,
        temperature_c: weather.tempC,
        humidity_pct: weather.humidityPct,
        wind_kmh: weather.windKmh,
        risk_score: pred.score,
        latitude: zone.latitude,
        longitude: zone.longitude,
        delivery_status: dispatch.delivery_status || (isOffline() ? 'queued_offline' : 'logged')
      };

      if (isOffline()) {
        enqueueOfflineAlert(alertRow);
        toast(`<strong>OFFLINE QUEUED:</strong> Alert saved for ${esc(zone.name)}. Tap SMS to send offline.`, 'warning');
      } else {
        const res = await insertRow('envirova_alerts', alertRow, false);
        if (res.data) state.alerts.unshift(res.data);
        toast(
          `<strong>AUTO-ALERT (${pred.score}/100):</strong> ${esc(zone.name)} — ${
            dispatch.delivery_status === 'sent_sms_webhook'
              ? 'SMS dispatched via server!'
              : 'Logged to Supabase & SMS ready.'
          }`,
          'critical'
        );
      }
    }
  }
  return pred;
}

// ---------------- RENDERING ----------------
function updateConnectivityUI() {
  const offline = isOffline();
  const qLen = getOfflineQueue().length;
  $('navQueueBadge').textContent = String(qLen);
  $('connStatusTag').textContent = offline ? 'OFFLINE MODE' : 'ONLINE';
  $('connStatusTag').className = `tag ${offline ? 'tag-moderate' : 'tag-low'}`;
  $('btnOfflineSim').textContent = state.forceOffline ? 'Exit Offline Simulation' : 'Toggle Offline Simulation';
  const dot = $('dbDot');
  if (offline) {
    dot.className = 'status-dot offline';
    $('dbStatusText').textContent = `Offline Cache · ${qLen} queued`;
  } else {
    dot.className = 'status-dot';
    $('dbStatusText').textContent = `Supabase Live · ${state.forestAreas.length} zones`;
  }
}

function fmtTemp(tempC, showUnit = true) {
  if (tempC == null || !Number.isFinite(Number(tempC))) return `--${showUnit ? '°' + state.tempUnit : ''}`;
  const c = Number(tempC);
  const v = state.tempUnit === 'F' ? +((c * 9) / 5 + 32).toFixed(1) : +c.toFixed(1);
  return `${v}${showUnit ? '°' + state.tempUnit : ''}`;
}

function speakFriendlyStatus(mode = 'now') {
  if (!('speechSynthesis' in window)) {
    toast('Voice readout is not supported in this browser.', 'warning');
    return;
  }
  const w = state.weatherData;
  const z = getSelectedZone();
  const placeName = state.activePlace?.fullLabel || z?.name || 'your selected area';
  if (!w) {
    toast('No live temperature loaded yet — search a place or click Refresh Live.', 'warning');
    return;
  }
  window.speechSynthesis.cancel();
  let text = '';
  if (mode === 'forecast' && w.forecast?.length) {
    const today = w.forecast[0];
    const nextRain = w.forecast.find((d) => d.rainMm >= 2);
    text = `Forecast for ${placeName}. Today reaches a high of ${fmtTemp(today.tempMax)} and a low of ${fmtTemp(today.tempMin)}, with ${today.rainProb} percent chance of rain. ` +
      (nextRain ? `Expect significant rainfall around ${nextRain.label}, which should help lower fire risk.` : 'No heavy rain is expected this week, so please stay alert to dry vegetation.');
  } else {
    const riskScore = z?.last_risk_score ?? '--';
    text = `Live Envirova update for ${placeName}. Current temperature is ${fmtTemp(w.tempC)}, feels like ${fmtTemp(w.feelsLikeC ?? w.tempC)}, and conditions are ${w.condition || 'fair'}. ` +
      `Humidity is ${w.humidityPct} percent, soil moisture is ${w.soilMoisturePct ?? 30} percent, and wind is ${w.windKmh} kilometers per hour. ` +
      `The wildfire risk score is ${riskScore} out of 100.`;
  }
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 0.98;
  window.speechSynthesis.speak(u);
  toast(`🔊 Reading ${mode === 'forecast' ? 'forecast' : 'live temperature'} for <strong>${esc(placeName)}</strong>.`);
}

function renderFriendlyHeroStrip() {
  const w = state.weatherData;
  const z = getSelectedZone();
  const placeName = state.activePlace?.fullLabel || z?.name || 'Select a forest or city';
  if (!w) {
    if ($('heroPlace')) $('heroPlace').textContent = placeName;
    return;
  }
  if ($('heroEmoji')) $('heroEmoji').textContent = w.conditionEmoji || '🌤️';
  if ($('heroTemp')) {
    $('heroTemp').textContent = fmtTemp(w.tempC);
    $('heroTemp').style.color = w.tempC > 42 ? '#ef4444' : w.tempC >= 35 ? '#f97316' : w.tempC <= 18 ? '#38bdf8' : '#ecfdf5';
  }
  if ($('heroPlace')) $('heroPlace').textContent = `${placeName} · ${w.condition || 'Clear'}`;
  if ($('heroSub')) {
    $('heroSub').textContent =
      `Feels like ${fmtTemp(w.feelsLikeC ?? w.tempC)} · H: ${fmtTemp(w.todayHighC ?? w.tempC)} / L: ${fmtTemp(w.todayLowC ?? w.tempC)} · Humidity ${w.humidityPct}% · Moisture ${w.soilMoisturePct ?? '--'}%`;
  }
  const riskScore = predictWildfireRisk({
    tempC: w.tempC,
    humidityPct: w.humidityPct,
    windKmh: w.windKmh,
    rainfallMm: w.rainfallMm,
    vegetationMoisture: w.moistureTier || z?.vegetation_moisture || 'moderate',
    slopeDeg: z?.slope_deg ?? 12,
    historicalFireCount: z?.historical_fire_count ?? 6
  }).score;
  if ($('heroAdvice')) {
    $('heroAdvice').textContent = friendlyAdvice({
      tempC: w.tempC,
      humidityPct: w.humidityPct,
      soilMoisturePct: w.soilMoisturePct ?? 30,
      windKmh: w.windKmh,
      rainfallMm: w.rainfallMm,
      riskScore
    });
  }
  if ($('heroElevation')) $('heroElevation').textContent = `Elev: ${w.elevationM != null ? `${w.elevationM} m` : '--'}`;
  if ($('heroUv')) $('heroUv').textContent = `UV: ${w.uvIndex ?? '--'}`;
  if ($('heroPressure')) $('heroPressure').textContent = `${w.pressureHpa ?? '--'} hPa`;
  if ($('heroSun')) $('heroSun').textContent = `☀ ${w.sunrise || '--'} / 🌙 ${w.sunset || '--'}`;
  if ($('heroLocalTime')) $('heroLocalTime').textContent = w.localTime ? `Local: ${w.localTime.slice(11, 16)}` : `Source: ${w.source === 'live_open_meteo' ? 'Live' : 'Cache'}`;
}

function renderKPIs() {
  const zones = state.forestAreas;
  const peakZone = zones.reduce((max, z) => ((z.last_risk_score ?? 0) > (max?.last_risk_score ?? 0) ? z : max), zones[0]);
  if (peakZone) {
    const score = peakZone.last_risk_score ?? 0;
    $('kpiPeakRisk').textContent = `${score}/100`;
    $('kpiPeakRisk').style.color = score > 80 ? '#ef4444' : score >= 65 ? '#f97316' : '#10b981';
    $('kpiPeakZone').textContent = `${peakZone.name} · ${score > 80 ? 'AUTO-ALERT ACTIVE' : 'Monitoring'}`;
  } else {
    $('kpiPeakRisk').textContent = '--';
  }

  const combinedCount = state.hotspots.length + state.nasaEvents.length;
  $('kpiHotspots').textContent = String(combinedCount);
  $('navHotspotBadge').textContent = String(combinedCount);
  $('navAlertBadge').textContent = String(state.alerts.length);
  const maxFrp = state.hotspots.reduce((m, h) => Math.max(m, Number(h.frp_mw || 0)), 0);
  $('kpiHotspotSub').textContent = `Supabase: ${state.hotspots.length} · NASA Live: ${state.nasaEvents.length}`;

  const sel = getSelectedZone();
  const w = state.weatherData;
  if (w) {
    $('kpiTempHum').textContent = `${fmtTemp(w.tempC)} / ${w.humidityPct}%`;
    $('kpiRainWind').textContent = `Wind ${w.windKmh} km/h · Rain ${w.rainfallMm} mm`;
    $('kpiWeatherSrc').textContent = w.source === 'live_open_meteo' ? 'LIVE GPS' : w.source === 'cached' ? 'CACHED' : 'SIM';
  } else if (sel) {
    $('kpiTempHum').textContent = `${fmtTemp(sel.last_temp_c)} / ${sel.last_humidity_pct ?? '--'}%`;
    $('kpiRainWind').textContent = `Wind ${sel.last_wind_kmh ?? '--'} km/h`;
  }

  const maxSmoke = state.smokeEvents.reduce((m, e) => Math.max(m, Number(e.smoke_confidence || 0)), 0);
  const aqi = state.liveAqi || estimateAQI(state.hotspots.length, w?.windKmh ?? 20, maxSmoke * 0.45);
  $('kpiAqi').textContent = `${aqi.aqi} ${aqi.label}`;
  $('kpiAqi').style.color = aqi.color;
  $('kpiAqiSub').textContent = state.liveAqi
    ? `LIVE PM2.5: ${aqi.pm25} · CO: ${aqi.co} µg/m³`
    : `Est. PM2.5: ${aqi.pm25} µg/m³`;
}

function renderCommandAiCard() {
  const zone = getSelectedZone();
  if (!zone) return;
  const pred = predictWildfireRisk({
    tempC: zone.last_temp_c ?? 38,
    humidityPct: zone.last_humidity_pct ?? 26,
    windKmh: zone.last_wind_kmh ?? 24,
    rainfallMm: zone.last_rainfall_mm ?? 0.2,
    vegetationMoisture: zone.vegetation_moisture || 'low',
    slopeDeg: zone.slope_deg || 18,
    historicalFireCount: zone.historical_fire_count || 10
  });

  $('selectedZoneTag').textContent = `${Number(zone.latitude).toFixed(3)}, ${Number(zone.longitude).toFixed(3)}`;
  $('selectedZoneName').textContent = zone.name;
  $('commandAiScore').textContent = `${pred.score}/100`;
  $('commandAiScore').style.color = pred.color;
  $('commandAiBadge').textContent = pred.level;
  $('commandAiBadge').style.background = `${pred.color}22`;
  $('commandAiBadge').style.color = pred.color;
  $('commandAiBadge').style.borderColor = `${pred.color}55`;
  $('commandAiBar').style.width = `${pred.score}%`;
  $('commandAiBar').style.background = `linear-gradient(90deg, #f59e0b, ${pred.color})`;

  $('commandAiFactors').innerHTML = pred.factors.slice(0, 5).map((f) => {
    const extra = f.key === 'vegetation' && state.weatherData?.soilMoisturePct != null
      ? ` (${state.weatherData.soilMoisturePct}% soil)`
      : '';
    return `
      <tr>
        <td>${esc(f.label)}</td>
        <td>${esc(f.value + extra)}</td>
      </tr>
    `;
  }).join('');

  $('tacticalBriefing').innerHTML = `
    <strong>Tactical AI Briefing:</strong> ${esc(zone.name)} shows a <strong>${pred.score}% (${pred.level})</strong> wildfire index
    with VPD <strong>${pred.vpd} kPa</strong>.
    ${pred.shouldAutoAlert
      ? `<span style="color:#fca5a5;"><strong>Action required:</strong> Threshold breached (${esc(pred.triggerReasons.join('; '))}). Alert staged for stored numbers.</span>`
      : 'Conditions are below auto-alert thresholds (>42°C & <30% RH or AI >80%). Continue scheduled GPS sweeps.'}`;

  // Auto-Alert Rule Cards
  const t = zone.last_temp_c ?? 0;
  const h = zone.last_humidity_pct ?? 100;
  const thHit = t > 42 && h < 30;
  const aiHit = pred.score > 80;
  const activeNums = getActiveContacts().length;
  $('commandRuleGrid').innerHTML = `
    <div class="rule-box ${thHit ? 'triggered' : ''}">
      <span>Temp &gt; 42°C &amp; RH &lt; 30%</span>
      <strong>${t}°C / ${h}% ${thHit ? '· BREACH' : '· OK'}</strong>
    </div>
    <div class="rule-box ${aiHit ? 'triggered' : ''}">
      <span>AI Prediction &gt; 80%</span>
      <strong>${pred.score}% ${aiHit ? '· BREACH' : '· OK'}</strong>
    </div>
    <div class="rule-box">
      <span>Auto-SMS Recipients</span>
      <strong>${activeNums} active number${activeNums === 1 ? '' : 's'}</strong>
    </div>
  `;
}

function renderChecklist() {
  const doneCount = EMERGENCY_CHECKLIST.filter((_, i) => state.checklistDone[i]).length;
  $('checklistProgress').textContent = `${doneCount}/${EMERGENCY_CHECKLIST.length} DONE`;
  $('rangerChecklist').innerHTML = EMERGENCY_CHECKLIST.map((item, i) => `
    <label class="checklist-item ${state.checklistDone[i] ? 'done' : ''}">
      <input type="checkbox" data-chk="${i}" ${state.checklistDone[i] ? 'checked' : ''} />
      <span>${esc(item)}</span>
    </label>
  `).join('');
  document.querySelectorAll('[data-chk]').forEach((el) => {
    el.addEventListener('change', (e) => {
      state.checklistDone[e.target.dataset.chk] = e.target.checked;
      renderChecklist();
    });
  });
}

function renderInteractiveAiLab() {
  const tempC = Number($('simTemp').value);
  const humidityPct = Number($('simHum').value);
  const windKmh = Number($('simWind').value);
  const rainfallMm = Number($('simRain').value);
  const vegetationMoisture = $('simVeg').value;

  $('lblSimTemp').textContent = `${tempC}°C`;
  $('lblSimHum').textContent = `${humidityPct}%`;
  $('lblSimWind').textContent = `${windKmh} km/h`;
  $('lblSimRain').textContent = `${rainfallMm.toFixed(1)} mm`;

  const pred = predictWildfireRisk({ tempC, humidityPct, windKmh, rainfallMm, vegetationMoisture, historicalFireCount: 14 });
  $('labAiScore').textContent = `${pred.score}/100`;
  $('labAiScore').style.color = pred.color;
  $('labAiBadge').textContent = pred.level;
  $('labAiBadge').style.background = `${pred.color}22`;
  $('labAiBadge').style.color = pred.color;
  $('labAiBadge').style.borderColor = `${pred.color}55`;
  $('labAiBar').style.width = `${pred.score}%`;
  $('labAiBar').style.background = `linear-gradient(90deg, #f59e0b, ${pred.color})`;

  $('labAiTriggerMsg').innerHTML = pred.shouldAutoAlert
    ? `<strong style="color:#fca5a5;">AUTO-ALERT WOULD FIRE:</strong> ${esc(pred.triggerReasons.join(' + '))}`
    : 'Below automatic alert thresholds (Temp > 42°C & RH < 30% or AI Score > 80%).';
  return pred;
}

function renderGpsAreasTable() {
  $('gpsAreasTableBody').innerHTML = state.forestAreas.map((z) => {
    const sc = z.last_risk_score ?? 0;
    return `
      <tr>
        <td>
          <strong>${esc(z.name)}</strong>
          <div class="dim mono" style="font-size:0.7rem;">${Number(z.latitude).toFixed(4)}, ${Number(z.longitude).toFixed(4)}</div>
        </td>
        <td class="mono">${z.last_temp_c ?? '--'}°C / ${z.last_humidity_pct ?? '--'}%</td>
        <td><span class="tag ${badgeClassForScore(sc)}">${sc}%</span></td>
        <td class="flex-row">
          <button class="btn btn-sm" data-scan-zone="${z.id}">Check GPS</button>
          <button class="btn btn-ghost btn-sm" data-focus-zone="${z.id}">Map</button>
          <button class="btn btn-ghost btn-sm" data-del-zone="${z.id}" title="Remove zone">✕</button>
        </td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="4" class="muted">No GPS forest areas yet. Click "+ Add Area".</td></tr>';

  document.querySelectorAll('[data-scan-zone]').forEach((b) => {
    b.addEventListener('click', async () => {
      const z = state.forestAreas.find((a) => a.id === b.dataset.scanZone);
      if (!z) return;
      b.textContent = 'Checking…';
      const w = await fetchLiveWeather(z.latitude, z.longitude, {
        forceOffline: isOffline(),
        vegetationMoisture: z.vegetation_moisture,
        historicalFireCount: z.historical_fire_count
      });
      await evaluateZoneAndAutoAlert(z, w, 'Manual GPS Scan');
      state.selectedZoneId = z.id;
      state.weatherData = w;
      renderAll();
  renderLiveTicker();
  renderSystemHealth();
      toast(`GPS checked for <strong>${esc(z.name)}</strong>: ${w.tempC}°C, ${w.humidityPct}% RH`);
    });
  });

  document.querySelectorAll('[data-focus-zone]').forEach((b) => {
    b.addEventListener('click', () => {
      const z = state.forestAreas.find((a) => a.id === b.dataset.focusZone);
      if (!z) return;
      state.selectedZoneId = z.id;
      switchView('command');
      map.flyTo(z.latitude, z.longitude, 11);
      renderCommandAiCard();
    });
  });

  document.querySelectorAll('[data-del-zone]').forEach((b) => {
    b.addEventListener('click', async () => {
      const id = b.dataset.delZone;
      await deleteRow('envirova_forest_areas', id, isOffline());
      state.forestAreas = state.forestAreas.filter((z) => z.id !== id);
      if (state.selectedZoneId === id) state.selectedZoneId = state.forestAreas[0]?.id || null;
      renderAll();
  renderLiveTicker();
  renderSystemHealth();
      toast('Forest zone removed from Supabase.');
    });
  });
}

function renderAlertsHistory() {
  $('alertHistoryBody').innerHTML = state.alerts.slice(0, 20).map((a) => `
    <tr>
      <td class="mono dim">${timeAgo(a.created_at)}</td>
      <td><strong>${esc(a.forest_name)}</strong></td>
      <td><span class="tag ${a.severity === 'critical' ? 'tag-critical' : 'tag-high'}">${esc(a.trigger_type)}</span></td>
      <td class="mono">${a.temperature_c ?? '--'}°C · ${a.humidity_pct ?? '--'}% · ${a.wind_kmh ?? '--'} km/h</td>
      <td><span class="tag ${badgeClassForScore(a.risk_score ?? 0)}">${a.risk_score ?? '--'}%</span></td>
      <td class="mono">${esc(a.delivery_status)}</td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="muted">No alerts logged yet.</td></tr>';
}

function logActivity(text, tone = 'emerald') {
  state.activityLog.unshift({ time: new Date().toLocaleTimeString(), text, tone });
  state.activityLog = state.activityLog.slice(0, 18);
  renderLiveTicker();
}

function renderLiveTicker() {
  const el = $('liveTickerFeed');
  if (!el) return;
  const tag = $('nasaLiveCountTag');
  if (tag) tag.textContent = `NASA LIVE: ${state.nasaEvents.length}`;
  el.innerHTML = state.activityLog.length
    ? state.activityLog.map((e) => `
      <div style="display:flex;gap:8px;align-items:baseline;border-bottom:1px solid rgba(148,197,174,0.06);padding-bottom:4px;">
        <span style="color:var(--text-dim);flex-shrink:0;">[${e.time}]</span>
        <span style="color:${e.tone === 'critical' ? '#fca5a5' : e.tone === 'sky' ? '#7dd3fc' : e.tone === 'amber' ? '#fde68a' : '#6ee7b7'};">${esc(e.text)}</span>
      </div>`).join('')
    : '<span class="dim">Initializing live NASA EONET, Open-Meteo & Supabase streams…</span>';
}

function renderSystemHealth() {
  const el = $('systemHealthGrid');
  if (!el) return;
  const items = [
    { name: 'Supabase Postgres + RLS', val: `${state.forestAreas.length} zones · ${state.alerts.length} alerts`, ok: !isOffline() },
    { name: 'Supabase Realtime Stream', val: state.realtimeConnected ? 'CONNECTED' : 'STANDBY', ok: state.realtimeConnected },
    { name: 'NASA EONET Live Wildfires', val: `${state.nasaEvents.length} open events`, ok: state.nasaEvents.length > 0 },
    { name: 'Open-Meteo Live Weather', val: state.weatherData?.source === 'live_open_meteo' ? 'LIVE' : 'CACHE', ok: state.weatherData?.source === 'live_open_meteo' },
    { name: 'Open-Meteo Live Air Quality', val: state.liveAqi ? `AQI ${state.liveAqi.aqi}` : 'ESTIMATED', ok: !!state.liveAqi },
    { name: 'PWA Offline Queue', val: `${getOfflineQueue().length} queued`, ok: true }
  ];
  el.innerHTML = items.map((it) => `
    <div class="rule-box" style="${it.ok ? 'border-color:rgba(16,185,129,0.4);' : ''}">
      <span>${esc(it.name)}</span>
      <strong style="color:${it.ok ? '#6ee7b7' : '#fde68a'};">${esc(it.val)}</strong>
    </div>`).join('');
}

function renderHotspotsTable() {
  const filter = $('satFilter')?.value || 'all';
  const combined = [...state.nasaEvents, ...state.hotspots];
  const rows = combined.filter((h) => filter === 'all' || h.satellite === filter);
  $('hotspotsTableBody').innerHTML = rows.map((h) => `
    <tr>
      <td>
        <strong>${esc(h.satellite)}</strong>
        ${h.title ? `<div class="dim" style="font-size:0.7rem;">${esc(h.title)}</div>` : ''}
      </td>
      <td class="mono">${Number(h.latitude).toFixed(4)}, ${Number(h.longitude).toFixed(4)}</td>
      <td class="mono">${Number(h.brightness_k).toFixed(1)} K</td>
      <td class="mono">${Number(h.frp_mw).toFixed(1)} MW</td>
      <td><span class="tag ${h.confidence >= 90 ? 'tag-critical' : h.confidence >= 75 ? 'tag-high' : 'tag-moderate'}">${h.confidence}%</span></td>
      <td class="dim mono">${timeAgo(h.detected_at)}</td>
      <td class="flex-row">
        <button class="btn btn-sm" data-fly-hot="${h.latitude},${h.longitude}">Locate</button>
        ${h.link ? `<a class="btn btn-ghost btn-sm" href="${esc(h.link)}" target="_blank" rel="noopener">NASA ↗</a>` : ''}
      </td>
    </tr>
  `).join('');

  document.querySelectorAll('[data-fly-hot]').forEach((b) => {
    b.addEventListener('click', () => {
      const [lat, lng] = b.dataset.flyHot.split(',').map(Number);
      switchView('command');
      map.flyTo(lat, lng, 12);
    });
  });
}

function renderSmokeTable() {
  $('smokeTableBody').innerHTML = state.smokeEvents.map((s) => `
    <tr>
      <td><strong>${esc(s.source_name)}</strong></td>
      <td class="mono">${esc(s.source_type)}</td>
      <td><span class="tag ${s.smoke_confidence >= 80 ? 'tag-critical' : s.smoke_confidence >= 55 ? 'tag-high' : 'tag-moderate'}">${s.smoke_confidence}%</span></td>
      <td class="mono">${s.pm25 ?? '--'} µg/m³</td>
      <td class="mono">${s.co_ppm ?? '--'}</td>
      <td><span class="tag ${s.status === 'active' ? 'tag-critical' : 'tag-low'}">${esc(s.status)}</span></td>
      <td class="dim mono">${timeAgo(s.created_at)}</td>
    </tr>
  `).join('');
}

function renderZonesPriority() {
  const q = ($('zoneSearchInput')?.value || '').trim().toLowerCase();
  const ranked = state.forestAreas
    .map((z) => ({ zone: z, v: calculateZoneVulnerability(z, state.hotspots) }))
    .filter(({ zone }) => !q || zone.name.toLowerCase().includes(q))
    .sort((a, b) => b.v.composite - a.v.composite);

  $('zonesPriorityBody').innerHTML = ranked.map(({ zone, v }, i) => `
    <tr>
      <td class="mono"><strong>#${i + 1}</strong></td>
      <td><strong>${esc(zone.name)}</strong></td>
      <td><span class="tag ${v.composite >= 80 ? 'tag-critical' : v.composite >= 65 ? 'tag-high' : 'tag-moderate'}">${v.priority}</span></td>
      <td class="mono">
        <div style="display:flex;align-items:center;gap:8px;">
          <strong>${v.composite}</strong>
          <div style="width:62px;height:6px;border-radius:999px;background:rgba(255,255,255,0.09);overflow:hidden;">
            <div style="width:${v.composite}%;height:100%;background:${v.composite >= 80 ? '#ef4444' : v.composite >= 65 ? '#f97316' : '#10b981'};"></div>
          </div>
        </div>
      </td>
      <td class="mono">${zone.last_risk_score ?? '--'}%</td>
      <td class="mono">${zone.slope_deg}°</td>
      <td class="mono">${zone.settlement_distance_km} km</td>
      <td class="mono">${zone.historical_fire_count}</td>
      <td><button class="btn btn-sm" data-prior-map="${zone.id}">Inspect</button></td>
    </tr>
  `).join('');

  document.querySelectorAll('[data-prior-map]').forEach((b) => {
    b.addEventListener('click', () => {
      const z = state.forestAreas.find((a) => a.id === b.dataset.priorMap);
      if (!z) return;
      state.selectedZoneId = z.id;
      switchView('command');
      map.flyTo(z.latitude, z.longitude, 11);
      renderCommandAiCard();
    });
  });
}

function renderContactsAndQueue() {
  $('contactsTableBody').innerHTML = state.contacts.map((c) => `
    <tr>
      <td><strong>${esc(c.name)}</strong><div class="dim" style="font-size:0.7rem;">${esc(c.role)}</div></td>
      <td class="mono">${esc(c.phone)}</td>
      <td class="mono" style="font-size:0.72rem;">&gt;${c.temp_threshold_c}°C / &lt;${c.humidity_threshold_pct}% / &gt;${c.risk_threshold_pct}%</td>
      <td><input type="checkbox" data-toggle-contact="${c.id}" ${c.active ? 'checked' : ''} style="accent-color:#10b981;" /></td>
      <td><button class="btn btn-ghost btn-sm" data-del-contact="${c.id}">✕</button></td>
    </tr>
  `).join('') || '<tr><td colspan="5" class="muted">No stored phone numbers yet.</td></tr>';

  document.querySelectorAll('[data-toggle-contact]').forEach((el) => {
    el.addEventListener('change', async (e) => {
      const id = e.target.dataset.toggleContact;
      const active = e.target.checked;
      await updateRow('envirova_alert_contacts', id, { active }, isOffline());
      state.contacts = state.contacts.map((c) => (c.id === id ? { ...c, active } : c));
      renderCommandAiCard();
    });
  });

  document.querySelectorAll('[data-del-contact]').forEach((b) => {
    b.addEventListener('click', async () => {
      const id = b.dataset.delContact;
      await deleteRow('envirova_alert_contacts', id, isOffline());
      state.contacts = state.contacts.filter((c) => c.id !== id);
      renderContactsAndQueue();
      renderCommandAiCard();
    });
  });

  const activePhones = getActiveContacts().map((c) => c.phone);
  $('btnDirectSms').href = buildSmsHref(activePhones, $('sosMessage').value);

  const q = getOfflineQueue();
  $('offlineQueueBox').innerHTML = q.length === 0
    ? 'Offline queue is empty. When internet drops, alerts queue locally and sync automatically to Supabase when reconnected.'
    : `<strong>${q.length} queued alert(s) waiting to sync:</strong><br/>` +
      q.slice(0, 4).map((e) => `• ${esc(e.forest_name || 'SOS')} — ${esc(e.message.slice(0, 72))}…`).join('<br/>');
}

function renderRainfallView() {
  const z = getSelectedZone();
  const placeName = state.activePlace?.fullLabel || z?.name || 'Selected area';
  const fc = state.weatherData?.forecast || [];
  const h24 = state.weatherData?.hourly24 || [];
  $('rainForecastSubtitle').textContent = `${placeName} · Source: ${state.weatherData?.source || 'loading'}`;
  if (h24.length) {
    renderHourlyTempChart('hourlyTempChart', h24, state.tempUnit);
  }
  if (fc.length) {
    renderRainfallChart('rainfallChart', fc);
    $('rainfallTableBody').innerHTML = fc.map((d) => `
      <tr>
        <td><strong>${esc(d.label)}</strong></td>
        <td class="mono">${fmtTemp(d.tempMax)} <span class="dim">/ ${fmtTemp(d.tempMin ?? d.tempMax - 7)}</span></td>
        <td class="mono">${d.humMin}%</td>
        <td class="mono">${d.windMax} km/h</td>
        <td class="mono" style="color:#38bdf8;">${d.rainMm} mm</td>
        <td class="mono">${d.rainProb}%</td>
        <td><span class="tag ${badgeClassForScore(d.riskScore)}">${d.riskScore}% · ${esc(d.riskLevel)}</span></td>
      </tr>
    `).join('');
  }
}

function renderHistoryView() {
  const years = [...new Set(state.historicalFires.map((f) => f.year))].sort((a, b) => b - a);
  const sel = $('histYearFilter');
  const prev = sel.value || 'all';
  sel.innerHTML = `<option value="all">All Years</option>` + years.map((y) => `<option value="${y}">${y}</option>`).join('');
  sel.value = years.map(String).includes(prev) ? prev : 'all';

  const filtered = state.historicalFires.filter((f) => sel.value === 'all' || String(f.year) === sel.value);
  renderHistoricalYearChart('histYearChart', filtered);
  renderHistoricalCauseChart('histCauseChart', filtered);

  $('histTableBody').innerHTML = filtered.map((f) => `
    <tr>
      <td><strong>${esc(f.location_name)}</strong></td>
      <td class="mono">${f.year} · M${String(f.month).padStart(2, '0')}</td>
      <td class="mono">${f.burned_ha} ha</td>
      <td>${esc(f.cause)}</td>
      <td><span class="tag ${f.severity === 'critical' ? 'tag-critical' : f.severity === 'high' ? 'tag-high' : 'tag-moderate'}">${esc(f.severity)}</span></td>
    </tr>
  `).join('');
}

function populateSpreadSelects() {
  const sel = $('spreadOriginSelect');
  const cur = sel.value || state.selectedZoneId;
  sel.innerHTML = state.forestAreas.map((z) => `<option value="${z.id}">${esc(z.name)} (${z.last_risk_score ?? '--'}%)</option>`).join('');
  if (cur) sel.value = cur;
}

function populateRouteSelects() {
  const s = $('routeStartSelect');
  const e = $('routeEndSelect');
  const opts = state.forestAreas.map((z) => `<option value="${z.id}">${esc(z.name)}</option>`).join('');
  s.innerHTML = opts;
  e.innerHTML = opts;
  if (state.forestAreas.length >= 2) {
    s.selectedIndex = 0;
    e.selectedIndex = 1;
  }
}

function renderMapData() {
  map.renderForestAreas(state.forestAreas, (zone) => {
    state.selectedZoneId = zone.id;
    renderCommandAiCard();
    renderKPIs();
  });
  map.renderHotspots([...state.nasaEvents, ...state.hotspots]);
  map.renderHistorical(state.historicalFires);
}

function renderLaptopGpsTelemetry() {
  const g = state.laptopGps;
  if (!g) return;
  const { gps, weather, zone, pred } = g;
  const srcEl = $('laptopGpsSourceTag');
  if (srcEl) {
    srcEl.textContent = gps.source === 'laptop_gps' ? 'LAPTOP GPS LOCKED' : 'NETWORK APPROX GPS';
    srcEl.className = `tag ${gps.source === 'laptop_gps' ? 'tag-low' : 'tag-moderate'}`;
  }
  if ($('laptopGpsMeta')) {
    $('laptopGpsMeta').textContent =
      `Saved as "${zone.name}" in Supabase · Accuracy ±${gps.accuracyM}m · Updated ${new Date(weather.fetchedAt).toLocaleTimeString()}`;
  }
  if ($('lgTemp')) {
    $('lgTemp').textContent = `${weather.tempC}°C`;
    $('lgTemp').style.color = weather.tempC > 42 ? '#ef4444' : weather.tempC > 35 ? '#f97316' : '#eef6f2';
  }
  if ($('lgDew')) $('lgDew').textContent = `Dew point: ${weather.dewPointC ?? '--'}°C`;
  if ($('lgHum')) {
    $('lgHum').textContent = `${weather.humidityPct}%`;
    $('lgHum').style.color = weather.humidityPct < 30 ? '#ef4444' : weather.humidityPct < 45 ? '#f59e0b' : '#38bdf8';
  }
  if ($('lgVpd')) $('lgVpd').textContent = `VPD dryness: ${weather.vpdKpa ?? pred.vpd} kPa`;
  if ($('lgMoisture')) {
    $('lgMoisture').textContent = `${weather.soilMoisturePct ?? '--'}%`;
    $('lgMoisture').style.color = weather.moistureColor || '#10b981';
  }
  if ($('lgMoistureLabel')) {
    $('lgMoistureLabel').textContent = weather.moistureLabel || pred.vegetationLabel;
  }
  if ($('lgRisk')) {
    $('lgRisk').textContent = `${pred.score}/100`;
    $('lgRisk').style.color = pred.color;
  }
  if ($('lgCoords')) $('lgCoords').textContent = `${gps.lat}, ${gps.lng}`;

  if ($('laptopGpsAnalysis')) {
    const tempNote = weather.tempC > 42
      ? 'CRITICAL heat (>42°C)'
      : weather.tempC >= 35
      ? 'Hot fire-weather regime'
      : weather.tempC >= 26
      ? 'Warm / moderate thermal load'
      : 'Cool ambient temperature';
    const humNote = weather.humidityPct < 30
      ? 'CRITICAL dry air (<30% RH)'
      : weather.humidityPct < 50
      ? 'Moderately dry air mass'
      : 'Healthy atmospheric humidity';
    const moistNote = (weather.soilMoisturePct ?? 30) < 15
      ? 'Parched surface fuel — ignites rapidly'
      : (weather.soilMoisturePct ?? 30) < 25
      ? 'Low soil/vegetation moisture — elevated ignition risk'
      : (weather.soilMoisturePct ?? 30) < 38
      ? 'Moderate fuel moisture'
      : 'High moisture content dampening fire spread';
    $('laptopGpsAnalysis').innerHTML =
      `<strong>Live Laptop Analysis (${esc(zone.name)}):</strong> ` +
      `Temp <strong>${weather.tempC}°C</strong> (${tempNote}) · ` +
      `Humidity <strong>${weather.humidityPct}%</strong> (${humNote}) · ` +
      `Soil/Veg Moisture <strong>${weather.soilMoisturePct ?? '--'}%</strong> (${moistNote}) · ` +
      `Wind <strong>${weather.windKmh} km/h</strong> · Rainfall <strong>${weather.rainfallMm} mm</strong>.<br/>` +
      `<strong>AI Assessment:</strong> ${pred.score}% (${esc(pred.level)}). ` +
      (pred.shouldAutoAlert
        ? `<span style="color:#fca5a5;"><strong>AUTO-ALERT TRIGGERED:</strong> ${esc(pred.triggerReasons.join(' | '))}</span>`
        : 'Saved to Supabase. Below automatic SMS alert thresholds (>42°C & <30% RH or AI >80%).');
  }
}

async function connectLaptopGpsAndSave({ switchToGpsView = true } = {}) {
  const topBtn = $('btnConnectLaptopGps');
  const cardBtn = $('btnConnectLaptopGpsCard');
  if (topBtn) { topBtn.disabled = true; topBtn.textContent = 'Locating GPS…'; }
  if (cardBtn) { cardBtn.disabled = true; cardBtn.textContent = 'Locating…'; }

  try {
    const gps = await getCurrentGPS({ allowNetworkFallback: true });
    const place = gps.placeLabel || (await reverseGeocodePlace(gps.lat, gps.lng));
    const zoneName = place ? `Laptop GPS — ${place}` : `Laptop GPS (${gps.lat.toFixed(2)}, ${gps.lng.toFixed(2)})`;

    const weather = await fetchLiveWeather(gps.lat, gps.lng, { forceOffline: isOffline() });
    const pred = predictWildfireRisk({
      tempC: weather.tempC,
      humidityPct: weather.humidityPct,
      windKmh: weather.windKmh,
      rainfallMm: weather.rainfallMm,
      vegetationMoisture: weather.moistureTier || 'moderate',
      slopeDeg: 10,
      historicalFireCount: 6
    });

    // Update existing Laptop GPS record if within 5 km to prevent duplicates
    const existing = state.forestAreas.find(
      (z) => z.region_code === 'laptop_gps' || haversineKm(z.latitude, z.longitude, gps.lat, gps.lng) < 5
    );
    const payload = {
      name: existing?.region_code === 'laptop_gps' ? zoneName : (existing ? existing.name : zoneName),
      region_code: existing?.region_code === 'laptop_gps' ? 'laptop_gps' : (existing ? existing.region_code : 'laptop_gps'),
      latitude: gps.lat,
      longitude: gps.lng,
      radius_km: existing?.radius_km || 12,
      vegetation_moisture: weather.moistureTier || 'moderate',
      slope_deg: existing?.slope_deg ?? 10,
      settlement_distance_km: existing?.settlement_distance_km ?? 2.0,
      historical_fire_count: existing?.historical_fire_count ?? 6,
      last_temp_c: weather.tempC,
      last_humidity_pct: weather.humidityPct,
      last_wind_kmh: weather.windKmh,
      last_wind_dir_deg: weather.windDirDeg,
      last_rainfall_mm: weather.rainfallMm,
      last_risk_score: pred.score,
      last_checked_at: new Date().toISOString()
    };

    let savedZone = null;
    if (existing) {
      const upd = await updateRow('envirova_forest_areas', existing.id, payload, isOffline());
      savedZone = upd.data || { ...existing, ...payload };
      state.forestAreas = state.forestAreas.map((a) => (a.id === existing.id ? savedZone : a));
    } else {
      const ins = await insertRow('envirova_forest_areas', payload, isOffline());
      savedZone = ins.data || { id: `local-${Date.now()}`, ...payload };
      state.forestAreas.unshift(savedZone);
    }

    state.selectedZoneId = savedZone.id;
    state.weatherData = weather;
    state.laptopGps = { gps, weather, zone: savedZone, pred };

    // Sync Interactive AI Predictor sliders to real laptop telemetry
    if ($('simTemp')) $('simTemp').value = weather.tempC;
    if ($('simHum')) $('simHum').value = weather.humidityPct;
    if ($('simWind')) $('simWind').value = weather.windKmh;
    if ($('simRain')) $('simRain').value = Math.min(30, weather.rainfallMm);
    if ($('simVeg') && weather.moistureTier) $('simVeg').value = weather.moistureTier;
    renderInteractiveAiLab();

    if (pred.shouldAutoAlert) {
      await evaluateZoneAndAutoAlert(savedZone, weather, 'Laptop GPS Live Check');
    }

    renderAll();
  renderLiveTicker();
  renderSystemHealth();
    renderLaptopGpsTelemetry();
    if (switchToGpsView) switchView('gps-alerts');
    map.flyTo(gps.lat, gps.lng, 12);

    const srcText = gps.source === 'laptop_gps' ? `Laptop GPS (±${gps.accuracyM}m)` : 'Approx. Wi-Fi/Network GPS';
    toast(
      `<strong>${srcText} saved!</strong> ${esc(savedZone.name)} — Temp <b>${weather.tempC}°C</b>, Humidity <b>${weather.humidityPct}%</b>, Moisture <b>${weather.soilMoisturePct}%</b>, AI <b>${pred.score}%</b>.`,
      pred.shouldAutoAlert ? 'critical' : 'info'
    );
  } catch (err) {
    toast(`GPS connection failed: ${esc(err.message)}. Allow Location access in browser/Windows Settings.`, 'warning');
  } finally {
    if (topBtn) { topBtn.disabled = false; topBtn.textContent = '📍 Connect Laptop GPS'; }
    if (cardBtn) { cardBtn.disabled = false; cardBtn.textContent = 'Connect & Save Laptop GPS'; }
  }
}

function renderAll() {
  updateConnectivityUI();
  renderFriendlyHeroStrip();
  renderKPIs();
  renderCommandAiCard();
  renderChecklist();
  renderLaptopGpsTelemetry();
  renderGpsAreasTable();
  renderAlertsHistory();
  renderHotspotsTable();
  renderSmokeTable();
  renderZonesPriority();
  renderContactsAndQueue();
  renderMapData();
  populateSpreadSelects();
  populateRouteSelects();
  if (state.view === 'rainfall') renderRainfallView();
  if (state.view === 'history') renderHistoryView();
}

// ---------------- SPREAD SIMULATION ----------------
function runSpread(hoursOverride = null) {
  const zoneId = $('spreadOriginSelect').value || state.selectedZoneId;
  const z = state.forestAreas.find((a) => a.id === zoneId) || getSelectedZone();
  if (!z) return;

  const windKmh = Number($('spWind').value);
  const windDirDeg = Number($('spDir').value);
  const humidityPct = Number($('spHum').value);
  const slopeDeg = Number($('spSlope').value);
  const hours = hoursOverride ?? Number($('spHours').value);
  const fuelFactor = z.vegetation_moisture === 'very_low' ? 1.35 : z.vegetation_moisture === 'low' ? 1.1 : z.vegetation_moisture === 'high' ? 0.6 : 0.85;

  $('lblSpWind').textContent = `${windKmh} km/h`;
  $('lblSpDir').textContent = `${windDirDeg}° ${compassDirection(windDirDeg)}`;
  $('lblSpHum').textContent = `${humidityPct}%`;
  $('lblSpSlope').textContent = `${slopeDeg}°`;
  $('lblSpHours').textContent = `${hours} hour${hours === 1 ? '' : 's'}`;
  $('spreadDirTag').textContent = `DOWNWIND → ${compassDirection(windDirDeg + 180)}`;

  const metrics = map.renderSpreadSimulation({
    lat: z.latitude, lng: z.longitude, windKmh, windDirDeg, humidityPct, slopeDeg, fuelFactor, hours
  });
  if (metrics) {
    $('spBurnedHa').textContent = `${metrics.burnedHa} ha`;
    $('spRate').textContent = `${metrics.rateKmH}`;
    $('spPerimeter').textContent = `${metrics.perimeterKm} km`;
    $('spReach').textContent = `${metrics.maxReachKm} km`;
    $('spreadSummaryNote').innerHTML = `Simulated <strong>${hours}h</strong> projection from <strong>${esc(z.name)}</strong> spreading <strong>${metrics.spreadDirection}</strong> at <strong>${metrics.rateKmH} km/h</strong>. Total projected perimeter: <strong>${metrics.perimeterKm} km</strong>.`;
  }
  return z;
}

// ---------------- SITREP GENERATOR ----------------
function generateSitrep() {
  const z = getSelectedZone();
  const top = state.alerts[0];
  const phones = getActiveContacts().map((c) => `${c.name} (${c.phone})`).join(', ') || 'None configured';
  return [
    `# ENVIROVA — WILDFIRE SITREP`,
    `Generated: ${new Date().toISOString()}`,
    `Supabase Sync: ${isOffline() ? 'Offline Cache' : 'Connected Live'}`,
    ``,
    `## Primary Focus Zone`,
    `- Zone: ${z ? z.name : 'N/A'}`,
    `- Coordinates: ${z ? `${z.latitude}, ${z.longitude}` : 'N/A'}`,
    `- Live Weather: ${state.weatherData ? `${state.weatherData.tempC}°C | ${state.weatherData.humidityPct}% RH | ${state.weatherData.windKmh} km/h wind | ${state.weatherData.rainfallMm} mm rain` : 'N/A'}`,
    `- AI Fire Risk Score: ${z?.last_risk_score ?? '--'}/100`,
    ``,
    `## Active Telemetry`,
    `- Satellite Hotspots (VIIRS/MODIS): ${state.hotspots.length}`,
    `- Active Smoke Events: ${state.smokeEvents.filter((s) => s.status === 'active').length}`,
    `- Stored Active SMS Recipients: ${phones}`,
    `- Latest Auto-Alert: ${top ? `${top.forest_name} (${top.trigger_type} · ${top.risk_score}%)` : 'None'}`,
    ``,
    `## Recommended Actions`,
    ...EMERGENCY_CHECKLIST.map((c, i) => `- [${state.checklistDone[i] ? 'x' : ' '}] ${c}`)
  ].join('\n');
}

// ---------------- COMMAND PALETTE ----------------
const CMD_ACTIONS = [
  { label: 'Go to Command Map', hint: 'View', run: () => switchView('command') },
  { label: 'Open GPS & AI Auto-Alert Lab', hint: 'View', run: () => switchView('gps-alerts') },
  { label: 'Add GPS Forest Area', hint: 'Action', run: () => openModal('addAreaModal') },
  { label: 'Open Fire Spread Simulation', hint: 'View', run: () => switchView('spread') },
  { label: 'Open Smoke Detection Studio', hint: 'View', run: () => switchView('smoke') },
  { label: 'Check 7-Day Rainfall Prediction', hint: 'View', run: () => switchView('rainfall') },
  { label: 'Compute Safe Emergency Route', hint: 'View', run: () => switchView('routes') },
  { label: 'Manage Stored Phone Numbers & Offline SOS', hint: 'View', run: () => switchView('offline') },
  { label: 'Export Tactical SITREP Report', hint: 'Export', run: () => { $('sitrepText').value = generateSitrep(); openModal('sitrepModal'); } },
  { label: 'Toggle Offline Simulation Mode', hint: 'Offline', run: () => { state.forceOffline = !state.forceOffline; updateConnectivityUI(); toast(`Offline simulation ${state.forceOffline ? 'ENABLED' : 'DISABLED'}.`); } }
];

function renderCmdResults(q = '') {
  const query = q.trim().toLowerCase();
  const zoneItems = state.forestAreas.map((z) => ({
    label: `Fly to: ${z.name}`,
    hint: `${z.last_risk_score ?? '--'}% risk`,
    run: () => { state.selectedZoneId = z.id; switchView('command'); map.flyTo(z.latitude, z.longitude, 11); renderCommandAiCard(); }
  }));
  const list = [...CMD_ACTIONS, ...zoneItems].filter((item) => !query || item.label.toLowerCase().includes(query));
  $('cmdResults').innerHTML = list.slice(0, 10).map((it, idx) => `
    <button class="cmd-item" data-cmd-idx="${idx}">${esc(it.label)}<span>${esc(it.hint)}</span></button>
  `).join('');
  document.querySelectorAll('[data-cmd-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      list[Number(btn.dataset.cmdIdx)]?.run();
      closeModal('cmdModal');
    });
  });
}

// ---------------- EVENT BINDING ----------------
function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
  document.querySelectorAll('[data-goto]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.goto)));
  document.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', () => closeModal(btn.dataset.close)));
  $('mobileMenuBtn').addEventListener('click', () => $('sidebar').classList.toggle('open'));

  // Region switcher
  const regSel = $('regionSelect');
  regSel.innerHTML = REGIONS.map((r) => `<option value="${r.code}">${esc(r.name)}</option>`).join('');
  regSel.value = state.regionCode;
  regSel.addEventListener('change', async () => {
    state.regionCode = regSel.value;
    const reg = REGIONS.find((r) => r.code === state.regionCode) || REGIONS[0];
    map.flyTo(reg.lat, reg.lng, reg.zoom);
    const match = state.forestAreas.find((z) => z.region_code === reg.code);
    if (match) {
      state.activePlace = null;
      state.selectedZoneId = match.id;
      state.weatherData = await fetchLiveWeather(match.latitude, match.longitude, { forceOffline: isOffline() });
      renderFriendlyHeroStrip();
      renderKPIs();
      renderCommandAiCard();
      if (state.view === 'rainfall') renderRainfallView();
    }
  });

  // Layer & basemap chips
  document.querySelectorAll('#layerChips .map-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      chip.classList.toggle('active');
      map.toggleLayer(chip.dataset.layer, chip.classList.contains('active'));
    });
  });
  document.querySelectorAll('#basemapChips .map-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#basemapChips .map-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      map.setBasemap(chip.dataset.basemap);
    });
  });

  // Topbar actions
  const syncUnitBtns = () => {
    document.querySelectorAll('#unitToggle button').forEach((b) => {
      b.classList.toggle('active', b.dataset.unit === state.tempUnit);
    });
  };
  syncUnitBtns();
  document.querySelectorAll('#unitToggle button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tempUnit = btn.dataset.unit;
      localStorage.setItem('envirova_unit', state.tempUnit);
      syncUnitBtns();
      renderFriendlyHeroStrip();
      renderKPIs();
      if (state.view === 'rainfall') renderRainfallView();
      toast(`Switched temperature display to <strong>°${state.tempUnit}</strong>.`);
    });
  });

  // Friendly Place Search & Accurate Temperature Checker
  let searchTimer = null;
  const selectSearchedPlace = async (place) => {
    $('placeDropdown')?.classList.remove('open');
    $('placeSearchInput').value = place.fullLabel;
    state.activePlace = place;
    const w = await fetchLiveWeather(place.lat, place.lng, { forceOffline: isOffline() });
    state.weatherData = w;
    // Sync AI Predictor lab sliders to accurate readings for this place
    if ($('simTemp')) $('simTemp').value = w.tempC;
    if ($('simHum')) $('simHum').value = w.humidityPct;
    if ($('simWind')) $('simWind').value = w.windKmh;
    if ($('simRain')) $('simRain').value = Math.min(30, w.rainfallMm);
    if ($('simVeg') && w.moistureTier) $('simVeg').value = w.moistureTier;
    renderInteractiveAiLab();
    renderFriendlyHeroStrip();
    renderKPIs();
    if (state.view === 'rainfall') renderRainfallView();
    map.flyTo(place.lat, place.lng, 12);
    toast(
      `${w.conditionEmoji} <strong>${esc(place.name)}</strong>: <b>${fmtTemp(w.tempC)}</b> (feels like ${fmtTemp(w.feelsLikeC)}) · Humidity <b>${w.humidityPct}%</b> · Moisture <b>${w.soilMoisturePct}%</b>`
    );
  };

  const runPlaceLookup = async () => {
    const q = $('placeSearchInput')?.value?.trim();
    if (!q || q.length < 2) return;
    const dd = $('placeDropdown');
    const results = await searchPlaces(q);
    if (!results.length) {
      dd.innerHTML = '<div class="place-option"><small>No matching places found — try a nearby city or forest name.</small></div>';
      dd.classList.add('open');
      return;
    }
    dd.innerHTML = results.map((r, i) => `
      <button type="button" class="place-option" data-place-idx="${i}">
        <div><strong>${esc(r.name)}</strong><small>${esc(r.admin || '')}</small></div>
        <span class="mono dim">${r.lat.toFixed(2)}, ${r.lng.toFixed(2)}</span>
      </button>
    `).join('');
    dd.classList.add('open');
    dd.querySelectorAll('[data-place-idx]').forEach((btn) => {
      btn.addEventListener('click', () => selectSearchedPlace(results[Number(btn.dataset.placeIdx)]));
    });
  };

  $('placeSearchInput')?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runPlaceLookup, 320);
  });
  $('placeSearchInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); runPlaceLookup(); }
  });
  $('btnPlaceSearch')?.addEventListener('click', runPlaceLookup);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.place-search-wrap')) $('placeDropdown')?.classList.remove('open');
  });

  $('btnSpeakStatus')?.addEventListener('click', () => speakFriendlyStatus('now'));
  $('btnSpeakForecast')?.addEventListener('click', () => speakFriendlyStatus('forecast'));
  $('btnSaveCurrentPlace')?.addEventListener('click', async () => {
    const p = state.activePlace;
    const w = state.weatherData;
    if (!p || !w) {
      toast('Search for a city or forest area first, then click Save Area.', 'warning');
      return;
    }
    const existing = state.forestAreas.find((z) => haversineKm(z.latitude, z.longitude, p.lat, p.lng) < 4);
    if (existing) {
      toast(`<strong>${esc(existing.name)}</strong> is already in your monitored areas.`);
      return;
    }
    const pred = predictWildfireRisk({
      tempC: w.tempC, humidityPct: w.humidityPct, windKmh: w.windKmh,
      rainfallMm: w.rainfallMm, vegetationMoisture: w.moistureTier || 'moderate', slopeDeg: 14, historicalFireCount: 5
    });
    const res = await insertRow('envirova_forest_areas', {
      name: p.fullLabel,
      region_code: 'custom',
      latitude: p.lat,
      longitude: p.lng,
      radius_km: 12,
      vegetation_moisture: w.moistureTier || 'moderate',
      slope_deg: 14,
      settlement_distance_km: 3.0,
      historical_fire_count: 5,
      last_temp_c: w.tempC,
      last_humidity_pct: w.humidityPct,
      last_wind_kmh: w.windKmh,
      last_wind_dir_deg: w.windDirDeg,
      last_rainfall_mm: w.rainfallMm,
      last_risk_score: pred.score,
      last_checked_at: new Date().toISOString()
    }, isOffline());
    if (res.data) {
      state.forestAreas.unshift(res.data);
      state.selectedZoneId = res.data.id;
      renderAll();
  renderLiveTicker();
  renderSystemHealth();
      toast(`Saved <strong>${esc(p.name)}</strong> to Supabase monitored areas!`);
    }
  });

  $('btnConnectLaptopGps').addEventListener('click', () => connectLaptopGpsAndSave({ switchToGpsView: true }));
  $('btnConnectLaptopGpsCard')?.addEventListener('click', () => connectLaptopGpsAndSave({ switchToGpsView: false }));

  // Live 60s Sync Toggle
  $('btnLiveSyncToggle')?.addEventListener('click', () => {
    state.liveSyncEnabled = !state.liveSyncEnabled;
    $('liveDot').className = state.liveSyncEnabled ? 'status-dot' : 'status-dot offline';
    $('liveCountdownLabel').textContent = state.liveSyncEnabled ? `LIVE · ${state.liveCountdown}s` : 'PAUSED';
    logActivity(state.liveSyncEnabled ? 'Real-time 60s auto-tracking resumed.' : 'Real-time auto-tracking paused.', 'sky');
  });

  // Hackathon Pitch Demo Hub
  $('btnOpenPitch')?.addEventListener('click', () => {
    renderSystemHealth();
    const appUrl = window.location.origin;
    if ($('pitchUrlText')) $('pitchUrlText').textContent = appUrl;
    if ($('pitchQrImg')) {
      $('pitchQrImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(appUrl)}`;
    }
    openModal('pitchModal');
  });
  $('btnCopyAppUrl')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      toast('Live ENVIROVA link copied to clipboard!');
    } catch {
      toast(`App URL: ${esc(window.location.origin)}`);
    }
  });
  $('btnScanAllZones')?.addEventListener('click', async () => {
    const btn = $('btnScanAllZones');
    if (btn) { btn.disabled = true; btn.textContent = 'Scanning all…'; }
    try {
      let breached = 0;
      await Promise.all(
        state.forestAreas.map(async (z) => {
          const w = await fetchLiveWeather(z.latitude, z.longitude, {
            forceOffline: isOffline(),
            vegetationMoisture: z.vegetation_moisture,
            historicalFireCount: z.historical_fire_count
          });
          const pred = await evaluateZoneAndAutoAlert(z, w, 'Multi-Zone Live Sweep');
          if (pred?.shouldAutoAlert) breached++;
        })
      );
      logActivity(`Multi-zone live sweep finished across ${state.forestAreas.length} zones (${breached} alert trigger${breached === 1 ? '' : 's'}).`, breached ? 'critical' : 'emerald');
      renderAll();
      toast(`Scanned all <strong>${state.forestAreas.length}</strong> forest zones live! ${breached ? `(${breached} auto-alert threshold breach)` : 'All zones updated.'}`, breached ? 'critical' : 'info');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '↻ Scan All Zones Live'; }
    }
  });
  $('btnDemoExtremeAlert')?.addEventListener('click', async () => {
    closeModal('pitchModal');
    const z = getSelectedZone();
    if (!z) return;
    $('simTemp').value = 43;
    $('simHum').value = 17;
    $('simWind').value = 38;
    $('simRain').value = 0;
    $('simVeg').value = 'very_low';
    renderInteractiveAiLab();
    await evaluateZoneAndAutoAlert(z, { tempC: 43, humidityPct: 17, windKmh: 38, windDirDeg: 250, rainfallMm: 0 }, 'Hackathon Judge Demo', true);
    logActivity(`DEMO: Extreme 43°C / 17% RH auto-alert triggered for ${z.name}.`, 'critical');
    renderAll();
  });
  $('btnDemoNasaRefresh')?.addEventListener('click', async () => {
    const res = await fetchNasaLiveWildfires(25);
    state.nasaEvents = res.events;
    logActivity(`Fetched ${res.events.length} LIVE active global wildfires from NASA EONET.`, 'sky');
    renderAll();
    renderSystemHealth();
    toast(`🛰 Loaded <strong>${res.events.length}</strong> real active wildfires from NASA EONET!`);
  });
  $('btnCopyPitchSummary')?.addEventListener('click', async () => {
    const summary = `ENVIROVA — AI Wildfire Detection & Emergency Command Center\n` +
      `• Live NASA EONET global wildfires (${state.nasaEvents.length} active events)\n` +
      `• Live Open-Meteo GPS weather, soil moisture (0-9cm) & Air Quality (PM2.5/CO/AQI)\n` +
      `• Automated alerts when Temp > 42°C & RH < 30% OR AI Fire Prediction > 80%\n` +
      `• Rothermel wind-driven fire spread simulation (1-12h)\n` +
      `• On-device watchtower + webcam/photo smoke detection (Canvas CV)\n` +
      `• A* safe emergency route finder avoiding fires & downwind smoke\n` +
      `• PWA Offline Alerts + Supabase Realtime persistence`;
    try {
      await navigator.clipboard.writeText(summary);
      toast('Hackathon summary copied to clipboard!');
    } catch {
      toast('Clipboard unavailable — open SITREP Export to copy.', 'warning');
    }
  });
  $('btnOpenAddArea').addEventListener('click', () => openModal('addAreaModal'));
  $('btnAddAreaInline').addEventListener('click', () => openModal('addAreaModal'));
  $('btnOpenSitrep').addEventListener('click', () => {
    $('sitrepText').value = generateSitrep();
    openModal('sitrepModal');
  });
  $('btnPrintSitrep').addEventListener('click', () => window.print());
  $('btnDownloadSitrep').addEventListener('click', () => {
    const blob = new Blob([$('sitrepText').value], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `envirova-sitrep-${Date.now()}.md`; a.click();
    URL.revokeObjectURL(url);
  });

  $('btnRefreshLive').addEventListener('click', refreshLiveAll);
  $('btnOfflineSim').addEventListener('click', () => {
    state.forceOffline = !state.forceOffline;
    updateConnectivityUI();
    toast(`Offline simulation ${state.forceOffline ? 'ENABLED' : 'DISABLED'}.`, state.forceOffline ? 'warning' : 'info');
  });

  $('bannerLogBtn').addEventListener('click', () => $('autoAlertBanner').classList.remove('visible'));
  $('btnSimulateSelected').addEventListener('click', () => {
    populateSpreadSelects();
    switchView('spread');
    runSpread();
    switchView('command');
    toast('Fire spread perimeter drawn on Command Map!');
  });

  // Add GPS Area Modal
  $('btnModalGps').addEventListener('click', async () => {
    try {
      const gps = await getCurrentGPS();
      $('aLat').value = gps.lat;
      $('aLng').value = gps.lng;
      toast(`GPS locked (±${gps.accuracyM}m): ${gps.lat}, ${gps.lng}`);
    } catch (err) {
      toast(esc(err.message), 'warning');
    }
  });
  $('btnModalPickMap').addEventListener('click', () => {
    closeModal('addAreaModal');
    switchView('command');
    $('mapPickBanner').classList.add('visible');
    map.enableCoordinatePick(({ lat, lng }) => {
      $('mapPickBanner').classList.remove('visible');
      $('aLat').value = lat;
      $('aLng').value = lng;
      openModal('addAreaModal');
      toast(`Selected GPS: ${lat}, ${lng}`);
    });
  });
  $('btnCancelPick').addEventListener('click', () => {
    map.cancelCoordinatePick();
    $('mapPickBanner').classList.remove('visible');
  });

  $('addAreaForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn?.disabled) return;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Saving & Analysing…'; }
    try {
      const payload = {
        name: $('aName').value.trim(),
        region_code: state.regionCode === 'all' ? 'custom' : state.regionCode,
        latitude: Number($('aLat').value),
        longitude: Number($('aLng').value),
        radius_km: Number($('aRadius').value) || 15,
        vegetation_moisture: $('aVeg').value,
        slope_deg: Number($('aSlope').value) || 18,
        historical_fire_count: Number($('aHist').value) || 0,
        settlement_distance_km: 4.5
      };
      const w = await fetchLiveWeather(payload.latitude, payload.longitude, {
        forceOffline: isOffline(),
        vegetationMoisture: payload.vegetation_moisture,
        historicalFireCount: payload.historical_fire_count
      });
      const pred = predictWildfireRisk({ ...w, vegetationMoisture: payload.vegetation_moisture, slopeDeg: payload.slope_deg, historicalFireCount: payload.historical_fire_count });
      const full = {
        ...payload,
        last_temp_c: w.tempC,
        last_humidity_pct: w.humidityPct,
        last_wind_kmh: w.windKmh,
        last_wind_dir_deg: w.windDirDeg,
        last_rainfall_mm: w.rainfallMm,
        last_risk_score: pred.score,
        last_checked_at: new Date().toISOString()
      };
      const res = await insertRow('envirova_forest_areas', full, isOffline());
      if (res.data) {
        state.forestAreas.unshift(res.data);
        state.selectedZoneId = res.data.id;
        state.weatherData = w;
        if (pred.shouldAutoAlert) {
          await evaluateZoneAndAutoAlert(res.data, w, 'New GPS Area');
        }
      }
      closeModal('addAreaModal');
      e.target.reset();
      renderAll();
  renderLiveTicker();
  renderSystemHealth();
      map.flyTo(payload.latitude, payload.longitude, 11);
      toast(`Added <strong>${esc(payload.name)}</strong> (${w.tempC}°C, ${w.humidityPct}% RH, AI ${pred.score}%).`);
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Save & Analyse Live GPS'; }
    }
  });

  // AI Predictor Lab
  ['simTemp', 'simHum', 'simWind', 'simRain', 'simVeg'].forEach((id) => {
    $(id).addEventListener('input', renderInteractiveAiLab);
    $(id).addEventListener('change', renderInteractiveAiLab);
  });
  $('btnLoadRefExample').addEventListener('click', () => {
    $('simTemp').value = 42;
    $('simHum').value = 18;
    $('simWind').value = 35;
    $('simRain').value = 0;
    $('simVeg').value = 'low';
    renderInteractiveAiLab();
  });
  $('btnUseMyGpsNow').addEventListener('click', () => connectLaptopGpsAndSave({ switchToGpsView: false }));
  $('btnTestAutoAlert').addEventListener('click', async () => {
    const z = getSelectedZone();
    if (!z) return;
    const w = {
      tempC: Number($('simTemp').value),
      humidityPct: Number($('simHum').value),
      windKmh: Number($('simWind').value),
      windDirDeg: 245,
      rainfallMm: Number($('simRain').value)
    };
    await evaluateZoneAndAutoAlert(z, w, 'AI Predictor Test', true);
    renderAll();
  renderLiveTicker();
  renderSystemHealth();
  });

  // Satellite
  $('satFilter').addEventListener('change', renderHotspotsTable);
  $('btnSimulateSatScan').addEventListener('click', async () => {
    const z = getSelectedZone();
    const baseLat = z ? z.latitude : 11.62;
    const baseLng = z ? z.longitude : 76.62;
    const row = {
      forest_area_id: z && !String(z.id).startsWith('local-') ? z.id : null,
      satellite: ['VIIRS NOAA-20', 'VIIRS S-NPP', 'MODIS Aqua'][Math.floor(Math.random() * 3)],
      latitude: +(baseLat + (Math.random() - 0.5) * 0.08).toFixed(5),
      longitude: +(baseLng + (Math.random() - 0.5) * 0.08).toFixed(5),
      brightness_k: +(335 + Math.random() * 32).toFixed(1),
      frp_mw: +(24 + Math.random() * 68).toFixed(1),
      confidence: Math.floor(76 + Math.random() * 23),
      detected_at: new Date().toISOString()
    };
    const res = await insertRow('envirova_hotspots', row, isOffline());
    if (res.data) state.hotspots.unshift(res.data);
    renderAll();
  renderLiveTicker();
  renderSystemHealth();
    toast(`Logged new <strong>${esc(row.satellite)}</strong> hotspot (${row.confidence}% conf).`, 'critical');
  });

  // Spread Simulation
  ['spWind', 'spDir', 'spHum', 'spSlope', 'spHours'].forEach((id) => {
    $(id).addEventListener('input', () => runSpread());
  });
  $('btnRunSpread').addEventListener('click', () => {
    const z = runSpread();
    if (z) {
      switchView('command');
      map.flyTo(z.latitude, z.longitude, 11);
    }
  });
  $('btnPlaySpread').addEventListener('click', () => {
    clearInterval(state.spreadAnimTimer);
    let h = 1;
    const z = runSpread(h);
    switchView('command');
    if (z) map.flyTo(z.latitude, z.longitude, 11);
    state.spreadAnimTimer = setInterval(() => {
      h++;
      if (h > 12) { clearInterval(state.spreadAnimTimer); return; }
      $('spHours').value = h;
      runSpread(h);
    }, 650);
  });
  $('btnClearSpread').addEventListener('click', () => {
    clearInterval(state.spreadAnimTimer);
    map.clearSpread();
    toast('Spread simulation overlay cleared.');
  });

  // Smoke Detection
  $('smokeIntensity').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('lblSmokeIntensity').textContent = `${v}%`;
    if (watchtower) watchtower.setIntensity(v / 100);
  });
  $('btnLogWatchtowerSmoke').addEventListener('click', async () => {
    const conf = Math.max(25, Math.round(42 + (Number($('smokeIntensity').value) / 100) * 54));
    const z = getSelectedZone();
    const row = {
      source_name: `Watchtower AI (${z?.name || 'Sector 04'})`,
      source_type: 'camera',
      smoke_confidence: conf,
      pm25: +(conf * 2.4).toFixed(1),
      co_ppm: +(conf * 0.25).toFixed(1),
      latitude: z?.latitude ?? 11.66,
      longitude: z?.longitude ?? 76.63,
      status: conf >= 70 ? 'active' : 'monitoring'
    };
    const res = await insertRow('envirova_smoke_events', row, isOffline());
    if (res.data) state.smokeEvents.unshift(res.data);
    renderSmokeTable();
    renderKPIs();
    toast(`Logged smoke event (${conf}% confidence) to Supabase.`, conf >= 70 ? 'critical' : 'warning');
  });

  $('smokeFileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = new Image();
    img.onload = async () => {
      const res = analyzeImageForSmoke(img, $('smokeAnalyzeCanvas'));
      $('smokeAnalyzeResult').innerHTML = `<strong>${res.detected ? '⚠️ Smoke Detected' : '✓ Clear'} (${res.confidence}%):</strong> ${esc(res.summary)} (${res.plumeCells} plume cells matched).`;
      if (res.detected) {
        const saved = await insertRow('envirova_smoke_events', {
          source_name: `Uploaded Photo (${file.name})`,
          source_type: 'upload',
          smoke_confidence: res.confidence,
          status: res.confidence >= 70 ? 'active' : 'monitoring'
        }, isOffline());
        if (saved.data) { state.smokeEvents.unshift(saved.data); renderSmokeTable(); }
      }
    };
    img.src = URL.createObjectURL(file);
  });

  $('btnStartWebcam').addEventListener('click', async () => {
    try {
      const video = $('smokeWebcam');
      state.webcamStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = state.webcamStream;
      await video.play();
      clearInterval(state.webcamTimer);
      state.webcamTimer = setInterval(() => {
        if (video.readyState >= 2) {
          const res = analyzeImageForSmoke(video, $('smokeAnalyzeCanvas'));
          $('smokeAnalyzeResult').innerHTML = `<strong>LIVE WEBCAM · ${res.detected ? 'SMOKE' : 'CLEAR'} (${res.confidence}%):</strong> ${esc(res.summary)}`;
        }
      }, 450);
      toast('Live webcam smoke analyzer active.');
    } catch (err) {
      toast(`Webcam unavailable: ${esc(err.message)}`, 'warning');
    }
  });
  $('btnStopWebcam').addEventListener('click', () => {
    clearInterval(state.webcamTimer);
    state.webcamStream?.getTracks().forEach((t) => t.stop());
    state.webcamStream = null;
    toast('Webcam stopped.');
  });

  // Rainfall & Zones
  $('btnRefreshRain').addEventListener('click', refreshLiveAll);
  $('zoneSearchInput').addEventListener('input', renderZonesPriority);

  // Emergency Routes
  $('btnComputeRoute').addEventListener('click', () => {
    const start = state.forestAreas.find((z) => z.id === $('routeStartSelect').value);
    const end = state.forestAreas.find((z) => z.id === $('routeEndSelect').value);
    if (!start || !end || start.id === end.id) {
      toast('Pick two different forest zones for routing.', 'warning');
      return;
    }
    const route = computeSafeRoute(
      { lat: start.latitude, lng: start.longitude },
      { lat: end.latitude, lng: end.longitude },
      state.hotspots,
      state.weatherData?.windDirDeg ?? 245
    );
    $('rtDist').textContent = `${route.distanceKm} km`;
    $('rtEta').textContent = `Est. ETA ${route.etaMin} min (avoided ${route.avoidedCount} hazard${route.avoidedCount === 1 ? '' : 's'})`;
    $('rtReduction').textContent = `-${route.riskReductionPct}%`;
    $('rtExposure').textContent = `Safe ${route.riskExposurePct}% vs Direct ${route.directExposurePct}%`;
    $('routeAdviceBox').innerHTML = `Green A* safe corridor plotted from <strong>${esc(start.name)}</strong> to <strong>${esc(end.name)}</strong>, detouring downwind smoke &amp; active thermal hotspots.`;
    map.renderRoute(route, start.name, end.name);
    switchView('command');
  });
  $('btnClearRoute').addEventListener('click', () => {
    map.clearRoute();
    toast('Route overlay cleared.');
  });

  // Contacts & Offline SOS
  $('addContactForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn?.disabled) return;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Saving…'; }
    try {
      const row = {
        name: $('cName').value.trim(),
        role: $('cRole').value.trim() || 'Forest Officer',
        phone: $('cPhone').value.trim(),
        temp_threshold_c: Number($('cTempThr').value) || 42,
        humidity_threshold_pct: Number($('cHumThr').value) || 30,
        risk_threshold_pct: 80,
        active: true
      };
      const res = await insertRow('envirova_alert_contacts', row, isOffline());
      if (res.data) state.contacts.unshift(res.data);
      e.target.reset();
      $('cTempThr').value = 42; $('cHumThr').value = 30;
      renderContactsAndQueue();
      renderCommandAiCard();
      toast(`Saved <strong>${esc(row.name)}</strong> (${esc(row.phone)}) to Supabase.`);
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '+ Save Phone Number to Supabase'; }
    }
  });
  $('sosMessage').addEventListener('input', renderContactsAndQueue);
  $('btnSendSos').addEventListener('click', async () => {
    const z = getSelectedZone();
    let gps = z ? { lat: z.latitude, lng: z.longitude } : null;
    try { gps = await getCurrentGPS(); } catch {}
    const phones = getActiveContacts().map((c) => c.phone);
    const msg = `${$('sosMessage').value} GPS: ${gps ? `${gps.lat}, ${gps.lng}` : 'unavailable'}`;
    const dispatch = await dispatchAlertViaServer({ phones, message: msg, meta: { sos: true } }, isOffline());
    const alertObj = {
      forest_name: z?.name || 'Manual Field SOS',
      trigger_type: 'MANUAL_SOS',
      severity: 'critical',
      message: msg,
      recipient_phones: phones,
      latitude: gps?.lat ?? null,
      longitude: gps?.lng ?? null,
      delivery_status: dispatch.delivery_status || (isOffline() ? 'queued_offline' : 'logged')
    };
    if (isOffline()) {
      enqueueOfflineAlert(alertObj);
      toast('<strong>OFFLINE:</strong> SOS queued locally! Use "Open SMS App" for offline cellular SMS.', 'warning');
    } else {
      const res = await insertRow('envirova_alerts', alertObj, false);
      if (res.data) state.alerts.unshift(res.data);
      toast('<strong>SOS logged to Supabase</strong> and SMS intent prepared!', 'critical');
    }
    playAlertChime(true);
    renderAlertsHistory();
    renderContactsAndQueue();
    updateConnectivityUI();
  });
  $('btnDownloadBeacon').addEventListener('click', () => {
    const z = getSelectedZone();
    downloadBeaconPayload({
      app: 'ENVIROVA',
      type: 'OFFLINE_EMERGENCY_BEACON',
      timestamp: new Date().toISOString(),
      message: $('sosMessage').value,
      zone: z?.name || 'Unknown',
      gps: z ? { lat: z.latitude, lng: z.longitude } : null,
      recipients: getActiveContacts().map((c) => c.phone)
    });
    toast('Offline emergency beacon JSON downloaded.');
  });
  $('btnEnableNotifications').addEventListener('click', async () => {
    const perm = await requestBrowserNotificationPermission();
    toast(`Browser notification status: <strong>${perm}</strong>`);
  });
  $('btnSyncQueue').addEventListener('click', syncOfflineQueue);

  // History
  $('histYearFilter').addEventListener('change', renderHistoryView);
  $('btnExportCsv').addEventListener('click', () => {
    const headers = ['location_name', 'region_code', 'year', 'month', 'latitude', 'longitude', 'burned_ha', 'cause', 'severity'];
    const csv = [headers.join(','), ...state.historicalFires.map((r) => headers.map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'envirova-historical-fires.csv'; a.click();
    URL.revokeObjectURL(url);
  });

  // Command Palette (Ctrl+K)
  $('btnCmdPalette').addEventListener('click', () => { renderCmdResults(''); openModal('cmdModal'); $('cmdSearch').focus(); });
  $('cmdSearch').addEventListener('input', (e) => renderCmdResults(e.target.value));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      renderCmdResults('');
      openModal('cmdModal');
      $('cmdSearch').focus();
    }
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
    }
  });

  // Browser online/offline listeners
  window.addEventListener('online', () => { updateConnectivityUI(); syncOfflineQueue(); });
  window.addEventListener('offline', () => { updateConnectivityUI(); toast('Network lost — Envirova switched to Offline Mode.', 'warning'); });
}

async function syncOfflineQueue() {
  if (isOffline()) { toast('Still offline — reconnect to sync queue.', 'warning'); return; }
  const q = getOfflineQueue();
  if (!q.length) { toast('Offline queue is already empty.'); return; }
  for (const item of q) {
    const { queueId, queuedAt, ...clean } = item;
    const res = await insertRow('envirova_alerts', { ...clean, delivery_status: 'logged' }, false);
    if (res.data) state.alerts.unshift(res.data);
  }
  saveOfflineQueue([]);
  renderAlertsHistory();
  renderContactsAndQueue();
  updateConnectivityUI();
  toast(`Synced ${q.length} offline alert(s) to Supabase!`);
}

async function refreshLiveAll(silent = false) {
  state.liveCountdown = 60;
  const z = getSelectedZone();
  if (z && !isOffline()) {
    const [w, aqi, nasa] = await Promise.all([
      fetchLiveWeather(z.latitude, z.longitude, {
        forceOffline: false,
        vegetationMoisture: z.vegetation_moisture,
        historicalFireCount: z.historical_fire_count
      }),
      fetchLiveAirQuality(z.latitude, z.longitude),
      fetchNasaLiveWildfires(25)
    ]);
    state.weatherData = w;
    if (aqi) state.liveAqi = aqi;
    if (nasa.events.length) state.nasaEvents = nasa.events;
    await evaluateZoneAndAutoAlert(z, w, silent ? 'Real-Time Sync' : 'Live Refresh');
    logActivity(`Synced ${z.name}: ${fmtTemp(w.tempC)}, ${w.humidityPct}% RH, ${w.soilMoisturePct}% soil · AQI ${state.liveAqi?.aqi ?? '--'} · NASA ${state.nasaEvents.length} fires.`, 'emerald');
  }
  const db = await fetchAllTables(isOffline());
  state.forestAreas = db.forestAreas.length ? db.forestAreas : state.forestAreas;
  state.contacts = db.contacts;
  state.alerts = db.alerts;
  state.hotspots = db.hotspots;
  state.smokeEvents = db.smokeEvents;
  state.historicalFires = db.historicalFires;
  renderAll();
  if (!silent) toast('Synced live NASA EONET, Open-Meteo Weather/AQI & Supabase data!');
}

// ---------------- INIT ----------------
async function bootstrap() {
  registerServiceWorker();
  map.init(11.62, 76.62, 10);
  bindEvents();
  renderInteractiveAiLab();
  logActivity('Booting Envirova Real-Time Command Center…', 'sky');

  // Initialize watchtower smoke simulator
  watchtower = new WatchtowerFeedSimulator('watchtowerCanvas', { intensity: 0.85 });
  watchtower.start();

  // Load Supabase data
  const db = await fetchAllTables(false);
  state.forestAreas = db.forestAreas;
  state.contacts = db.contacts;
  state.alerts = db.alerts;
  state.hotspots = db.hotspots;
  state.smokeEvents = db.smokeEvents;
  state.historicalFires = db.historicalFires;
  state.selectedZoneId = state.forestAreas[0]?.id || null;
  logActivity(`Supabase loaded: ${state.forestAreas.length} zones, ${state.hotspots.length} hotspots, ${state.alerts.length} alerts.`, 'emerald');

  // Subscribe to Supabase Realtime live updates
  subscribeToEnvirovaChanges((table, payload) => {
    state.realtimeConnected = true;
    logActivity(`Supabase Realtime [${table}]: ${payload.eventType || 'UPDATE'}`, 'sky');
    refreshLiveAll(true);
  }).then((ch) => {
    if (ch) {
      state.realtimeConnected = true;
      renderSystemHealth();
    }
  });

  renderAll();

  // Fetch initial real-time Weather + Air Quality + NASA EONET active wildfires in parallel
  const sel = getSelectedZone();
  const [weatherRes, aqiRes, nasaRes] = await Promise.all([
    sel ? fetchLiveWeather(sel.latitude, sel.longitude, { vegetationMoisture: sel.vegetation_moisture, historicalFireCount: sel.historical_fire_count }) : Promise.resolve(null),
    sel ? fetchLiveAirQuality(sel.latitude, sel.longitude) : Promise.resolve(null),
    fetchNasaLiveWildfires(25)
  ]);
  if (weatherRes) state.weatherData = weatherRes;
  if (aqiRes) state.liveAqi = aqiRes;
  if (nasaRes.events.length) state.nasaEvents = nasaRes.events;

  logActivity(`NASA EONET live stream active: ${state.nasaEvents.length} global wildfires detected.`, state.nasaEvents.length ? 'amber' : 'emerald');
  if (aqiRes) logActivity(`Open-Meteo Air Quality LIVE: US AQI ${aqiRes.aqi} (${aqiRes.label}), PM2.5 ${aqiRes.pm25} µg/m³.`, 'sky');
  if (sel && weatherRes) {
    await evaluateZoneAndAutoAlert(sel, weatherRes, 'Initial Live Check');
  }
  renderAll();

  // Live 1-second ticker counting down to every 60-second real-time sync
  setInterval(() => {
    if (!state.liveSyncEnabled || isOffline()) return;
    state.liveCountdown--;
    if ($('liveCountdownLabel')) $('liveCountdownLabel').textContent = `LIVE · ${Math.max(0, state.liveCountdown)}s`;
    if (state.liveCountdown <= 0) {
      state.liveCountdown = 60;
      refreshLiveAll(true);
    }
  }, 1000);
}

bootstrap();
