// Envirova Interactive Tactical Map (Leaflet)
// Supports Satellite Hotspots, Risk Heatmap, Fire Spread Simulation, Emergency Routing, Historical Clusters & GPS Picker

import { BASEMAPS, RISK_COLORS } from './config.js';
import { compassDirection } from './ai-model.js';

function riskColor(score) {
  if (score >= 85) return RISK_COLORS.critical;
  if (score >= 70) return RISK_COLORS.high;
  if (score >= 50) return RISK_COLORS.elevated;
  if (score >= 30) return RISK_COLORS.moderate;
  return RISK_COLORS.low;
}

export class EnvirovaMap {
  constructor(containerId) {
    this.containerId = containerId;
    this.map = null;
    this.baseLayer = null;
    this.layers = {};
    this.pickCallback = null;
    this.spreadOrigin = null;
  }

  init(lat = 11.62, lng = 76.62, zoom = 10) {
    if (this.map || !window.L) return;
    const el = document.getElementById(this.containerId);
    if (!el) return;

    this.map = window.L.map(this.containerId, {
      zoomControl: false,
      attributionControl: true
    }).setView([lat, lng], zoom);

    window.L.control.zoom({ position: 'bottomright' }).addTo(this.map);

    this.setBasemap('dark');

    this.layers = {
      heatmap: window.L.layerGroup().addTo(this.map),
      zones: window.L.layerGroup().addTo(this.map),
      hotspots: window.L.layerGroup().addTo(this.map),
      spread: window.L.layerGroup().addTo(this.map),
      route: window.L.layerGroup().addTo(this.map),
      historical: window.L.layerGroup()
    };

    this.map.on('click', (e) => {
      if (this.pickCallback) {
        const cb = this.pickCallback;
        this.pickCallback = null;
        this.map.getContainer().style.cursor = '';
        cb({ lat: +e.latlng.lat.toFixed(5), lng: +e.latlng.lng.toFixed(5) });
      }
    });

    setTimeout(() => this.map && this.map.invalidateSize(), 200);
  }

  setBasemap(key = 'dark') {
    if (!this.map || !window.L) return;
    const cfg = BASEMAPS[key] || BASEMAPS.dark;
    if (this.baseLayer) this.map.removeLayer(this.baseLayer);
    this.baseLayer = window.L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: 18
    }).addTo(this.map);
  }

  flyTo(lat, lng, zoom = 11) {
    if (!this.map) return;
    this.map.flyTo([lat, lng], zoom, { duration: 1.1 });
  }

  enableCoordinatePick(callback) {
    if (!this.map) return;
    this.pickCallback = callback;
    this.map.getContainer().style.cursor = 'crosshair';
  }

  cancelCoordinatePick() {
    this.pickCallback = null;
    if (this.map) this.map.getContainer().style.cursor = '';
  }

  toggleLayer(name, visible) {
    const group = this.layers[name];
    if (!group || !this.map) return;
    if (visible && !this.map.hasLayer(group)) group.addTo(this.map);
    if (!visible && this.map.hasLayer(group)) this.map.removeLayer(group);
  }

  renderForestAreas(areas = [], onSelect) {
    if (!this.layers.zones || !this.layers.heatmap || !window.L) return;
    this.layers.zones.clearLayers();
    this.layers.heatmap.clearLayers();

    areas.forEach((zone) => {
      const score = zone.last_risk_score ?? 50;
      const color = riskColor(score);
      const rMeters = (zone.radius_km || 12) * 1000;

      // Multi-ring radial heatmap glow
      [1.35, 0.9, 0.45].forEach((mult, i) => {
        window.L.circle([zone.latitude, zone.longitude], {
          radius: rMeters * mult,
          stroke: false,
          fillColor: color,
          fillOpacity: score >= 80 ? [0.06, 0.11, 0.18][i] : [0.04, 0.08, 0.13][i],
          interactive: false
        }).addTo(this.layers.heatmap);
      });

      // Zone boundary circle
      const ring = window.L.circle([zone.latitude, zone.longitude], {
        radius: rMeters * 0.72,
        color,
        weight: 1.4,
        dashArray: score > 80 ? null : '5 5',
        fillOpacity: 0.04
      }).addTo(this.layers.zones);

      ring.bindPopup(`
        <div class="map-popup">
          <div class="map-popup-badge" style="background:${color}22;color:${color};border:1px solid ${color}55">AI Risk ${score}/100</div>
          <strong>${escapeHtml(zone.name)}</strong>
          <div class="map-popup-grid">
            <span>Temp</span><b>${zone.last_temp_c ?? '--'}°C</b>
            <span>Humidity</span><b>${zone.last_humidity_pct ?? '--'}%</b>
            <span>Wind</span><b>${zone.last_wind_kmh ?? '--'} km/h</b>
            <span>Rain</span><b>${zone.last_rainfall_mm ?? '--'} mm</b>
          </div>
          <div class="map-popup-coords">${Number(zone.latitude).toFixed(4)}, ${Number(zone.longitude).toFixed(4)}</div>
        </div>
      `);

      ring.on('click', () => onSelect && onSelect(zone));

      // Center zone badge marker
      const icon = window.L.divIcon({
        className: 'zone-pin-wrapper',
        html: `<div class="zone-pin" style="border-color:${color};box-shadow:0 0 12px ${color}66">
          <span class="zone-pin-score" style="color:${color}">${score}</span>
        </div>`,
        iconSize: [34, 34],
        iconAnchor: [17, 17]
      });
      const m = window.L.marker([zone.latitude, zone.longitude], { icon }).addTo(this.layers.zones);
      m.on('click', () => onSelect && onSelect(zone));
    });
  }

  renderHotspots(hotspots = []) {
    if (!this.layers.hotspots || !window.L) return;
    this.layers.hotspots.clearLayers();

    hotspots.forEach((h) => {
      const intense = h.confidence >= 90 || h.frp_mw >= 55;
      const color = intense ? '#ef4444' : '#f97316';
      const icon = window.L.divIcon({
        className: 'hotspot-marker-wrap',
        html: `<div class="hotspot-pulse ${intense ? 'intense' : ''}" style="--hcolor:${color}"><span></span></div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      });
      const marker = window.L.marker([h.latitude, h.longitude], { icon }).addTo(this.layers.hotspots);
      marker.bindPopup(`
        <div class="map-popup">
          <div class="map-popup-badge" style="background:#ef444422;color:#fca5a5;border:1px solid #ef444466">${escapeHtml(h.satellite)}</div>
          <strong>Active Fire Hotspot</strong>
          <div class="map-popup-grid">
            <span>Confidence</span><b>${h.confidence}%</b>
            <span>Brightness</span><b>${Number(h.brightness_k).toFixed(1)} K</b>
            <span>FRP Power</span><b>${Number(h.frp_mw).toFixed(1)} MW</b>
            <span>Detected</span><b>${timeAgo(h.detected_at)}</b>
          </div>
          <div class="map-popup-coords">${Number(h.latitude).toFixed(4)}, ${Number(h.longitude).toFixed(4)}</div>
        </div>
      `);
    });
  }

  renderHistorical(fires = []) {
    if (!this.layers.historical || !window.L) return;
    this.layers.historical.clearLayers();
    fires.forEach((f) => {
      const r = Math.min(20, Math.max(7, Math.sqrt(f.burned_ha || 100) * 0.42));
      window.L.circleMarker([f.latitude, f.longitude], {
        radius: r,
        color: '#a855f7',
        weight: 1.5,
        fillColor: '#a855f7',
        fillOpacity: 0.25
      })
        .bindPopup(`
          <div class="map-popup">
            <div class="map-popup-badge" style="background:#a855f722;color:#d8b4fe;border:1px solid #a855f766">${f.year} · Month ${f.month}</div>
            <strong>${escapeHtml(f.location_name)}</strong>
            <div class="map-popup-grid">
              <span>Burned</span><b>${f.burned_ha} ha</b>
              <span>Cause</span><b>${escapeHtml(f.cause)}</b>
              <span>Severity</span><b>${escapeHtml(f.severity)}</b>
            </div>
          </div>
        `)
        .addTo(this.layers.historical);
    });
  }

  renderSpreadSimulation({ lat, lng, windKmh, windDirDeg, humidityPct, slopeDeg, fuelFactor = 1, hours = 6 }) {
    if (!this.layers.spread || !window.L) return null;
    this.layers.spread.clearLayers();
    this.spreadOrigin = { lat, lng };

    // Rothermel-inspired elliptical fire spread model
    const baseRateKmH = 0.28 * fuelFactor * (1 + windKmh / 24) * (1 + Math.max(0, 45 - humidityPct) / 65) * (1 + slopeDeg / 65);
    const downwindBearing = ((windDirDeg + 180) % 360) * (Math.PI / 180);
    const eccentricity = Math.min(2.9, 1.1 + windKmh / 22);

    const steps = [];
    for (let h = 1; h <= hours; h++) {
      steps.push(h);
    }
    const drawHours = steps.length > 5 ? [1, Math.round(hours * 0.35), Math.round(hours * 0.68), hours] : steps;
    const uniqueHours = [...new Set(drawHours)].sort((a, b) => b - a);

    const latScale = 1 / 111.32;
    const lngScale = 1 / (111.32 * Math.cos((lat * Math.PI) / 180));

    uniqueHours.forEach((h) => {
      const semiMajorKm = Math.max(0.4, baseRateKmH * h * 1.15);
      const semiMinorKm = semiMajorKm / eccentricity;
      const centerShiftKm = semiMajorKm * 0.56; // fire races downwind
      const pts = [];
      for (let i = 0; i < 42; i++) {
        const theta = (i / 42) * Math.PI * 2;
        const localX = Math.cos(theta) * semiMajorKm + centerShiftKm;
        const localY = Math.sin(theta) * semiMinorKm;
        // Rotate by downwindBearing (0 = North/+lat, 90 = East/+lng)
        const dNorthKm = localX * Math.cos(downwindBearing) - localY * Math.sin(downwindBearing);
        const dEastKm = localX * Math.sin(downwindBearing) + localY * Math.cos(downwindBearing);
        pts.push([lat + dNorthKm * latScale, lng + dEastKm * lngScale]);
      }

      const ratio = h / Math.max(1, hours);
      const color = ratio > 0.72 ? '#ef4444' : ratio > 0.4 ? '#f97316' : '#facc15';
      window.L.polygon(pts, {
        color,
        weight: h === hours ? 2.2 : 1.2,
        dashArray: h === hours ? '6 4' : null,
        fillColor: color,
        fillOpacity: h === hours ? 0.14 : 0.19
      })
        .bindTooltip(`T+${h}h projected front`, { sticky: true })
        .addTo(this.layers.spread);
    });

    // Wind vector arrow
    const arrowKm = Math.max(2.2, baseRateKmH * hours * 1.45);
    const tipLat = lat + Math.cos(downwindBearing) * arrowKm * latScale;
    const tipLng = lng + Math.sin(downwindBearing) * arrowKm * lngScale;
    window.L.polyline([[lat, lng], [tipLat, tipLng]], {
      color: '#38bdf8',
      weight: 2.5,
      dashArray: '4 6'
    }).addTo(this.layers.spread);

    const tipIcon = window.L.divIcon({
      className: 'wind-tip-wrap',
      html: `<div class="wind-tip-pill">WIND → ${compassDirection(windDirDeg + 180)} ${windKmh} km/h</div>`,
      iconSize: [140, 22],
      iconAnchor: [70, 11]
    });
    window.L.marker([tipLat, tipLng], { icon: tipIcon, interactive: false }).addTo(this.layers.spread);

    // Ignition origin marker
    window.L.circleMarker([lat, lng], {
      radius: 7,
      color: '#fff',
      weight: 2,
      fillColor: '#ef4444',
      fillOpacity: 1
    }).bindTooltip('Simulation Ignition Origin').addTo(this.layers.spread);

    const finalMajor = baseRateKmH * hours * 1.15;
    const finalMinor = finalMajor / eccentricity;
    const burnedHa = Math.round(Math.PI * finalMajor * finalMinor * 100);
    const perimeterKm = +(2 * Math.PI * Math.sqrt((finalMajor ** 2 + finalMinor ** 2) / 2)).toFixed(1);

    return {
      rateKmH: +baseRateKmH.toFixed(2),
      burnedHa,
      perimeterKm,
      spreadDirection: compassDirection(windDirDeg + 180),
      maxReachKm: +(finalMajor * 1.56).toFixed(1)
    };
  }

  clearSpread() {
    this.layers.spread?.clearLayers();
  }

  renderRoute(routeResult, startLabel = 'Rescue Base', endLabel = 'Target Zone') {
    if (!this.layers.route || !window.L) return;
    this.layers.route.clearLayers();
    if (!routeResult) return;

    // Direct (hazardous) reference line
    window.L.polyline(routeResult.directPath, {
      color: '#ef4444',
      weight: 2,
      opacity: 0.65,
      dashArray: '6 8'
    }).bindTooltip('Direct path (higher fire/smoke exposure)').addTo(this.layers.route);

    // Safe A* corridor
    window.L.polyline(routeResult.safePath, {
      color: '#10b981',
      weight: 4.5,
      opacity: 0.95
    }).bindTooltip(`Safe corridor · ${routeResult.distanceKm} km · ${routeResult.etaMin} min`).addTo(this.layers.route);

    const startPt = routeResult.safePath[0];
    const endPt = routeResult.safePath[routeResult.safePath.length - 1];
    window.L.circleMarker(startPt, {
      radius: 8, color: '#fff', weight: 2, fillColor: '#10b981', fillOpacity: 1
    }).bindTooltip(`Start: ${startLabel}`, { permanent: false }).addTo(this.layers.route);

    window.L.circleMarker(endPt, {
      radius: 8, color: '#fff', weight: 2, fillColor: '#38bdf8', fillOpacity: 1
    }).bindTooltip(`Destination: ${endLabel}`, { permanent: false }).addTo(this.layers.route);

    this.map.fitBounds(window.L.latLngBounds(routeResult.safePath).pad(0.28));
  }

  clearRoute() {
    this.layers.route?.clearLayers();
  }

  invalidate() {
    if (this.map) setTimeout(() => this.map.invalidateSize(), 120);
  }
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function timeAgo(ts) {
  if (!ts) return 'just now';
  const diffMin = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const h = Math.round(diffMin / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}
