// Offline Emergency Alerts, Queue Sync, SMS Dispatch & PWA Service Worker Manager

const OFFLINE_QUEUE_KEY = 'envirova_offline_alert_queue_v1';

export function getOfflineQueue() {
  try { return JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]'); }
  catch { return []; }
}

export function saveOfflineQueue(queue) {
  try { localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue)); }
  catch {}
}

export function enqueueOfflineAlert(alertObj) {
  const q = getOfflineQueue();
  const entry = {
    queueId: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    queuedAt: new Date().toISOString(),
    ...alertObj
  };
  q.unshift(entry);
  saveOfflineQueue(q);
  return entry;
}

export async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      return { ok: true, scope: reg.scope };
    } catch (err) {
      return { ok: false, error: err?.message };
    }
  }
  return { ok: false, error: 'Service Worker unsupported' };
}

export function requestBrowserNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    return Notification.requestPermission().catch(() => 'denied');
  }
  return Promise.resolve('Notification' in window ? Notification.permission : 'unsupported');
}

export function sendLocalNotification(title, body) {
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, {
        body,
        tag: 'envirova-fire-alert',
        requireInteraction: true
      });
    } catch {}
  }
}

export function buildSmsHref(phones, message) {
  const clean = (phones || []).filter((p) => p && !p.endsWith('0000000000'));
  const target = clean.length > 0 ? clean.join(',') : '';
  return `sms:${target}?body=${encodeURIComponent(message)}`;
}

export function downloadBeaconPayload(payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `envirova-sos-beacon-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function dispatchAlertViaServer({ phones, message, meta }, forceOffline = false) {
  if (forceOffline || !navigator.onLine) {
    return { ok: false, offline: true, delivery_status: 'queued_offline' };
  }
  try {
    const res = await fetch('/api/send-alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phones, message, meta })
    });
    if (!res.ok) {
      return { ok: false, delivery_status: 'sms_intent_ready' };
    }
    return await res.json();
  } catch {
    // Local Python preview server has no /api/send-alert serverless runtime
    return { ok: true, provider: 'client_only', delivery_status: 'sms_intent_ready' };
  }
}

export function getCurrentGPS(options = {}) {
  const allowNetworkFallback = options.allowNetworkFallback !== false;

  const tryBrowserGeo = () =>
    new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('GPS Geolocation not supported on this device.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({
          lat: +pos.coords.latitude.toFixed(5),
          lng: +pos.coords.longitude.toFixed(5),
          accuracyM: Math.round(pos.coords.accuracy || 0),
          source: 'laptop_gps'
        }),
        (err) => reject(new Error(err.message || 'Location permission denied.')),
        { enableHighAccuracy: true, timeout: 9000, maximumAge: 30000 }
      );
    });

  const tryNetworkApprox = async () => {
    // Public read-only IP geolocation fallback for laptops without GPS hardware / disabled OS location
    const res = await fetch('https://get.geojs.io/v1/ip/geo.json');
    if (!res.ok) throw new Error('Network location unavailable');
    const data = await res.json();
    const lat = Number(data.latitude);
    const lng = Number(data.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('Invalid coordinates');
    const cityLabel = [data.city, data.region].filter(Boolean).join(', ');
    return {
      lat: +lat.toFixed(5),
      lng: +lng.toFixed(5),
      accuracyM: 5000,
      source: 'network_approx',
      placeLabel: cityLabel || data.country || null
    };
  };

  return tryBrowserGeo().catch(async (err) => {
    if (!allowNetworkFallback || !navigator.onLine) throw err;
    try {
      return await tryNetworkApprox();
    } catch {
      throw err;
    }
  });
}

export async function reverseGeocodePlace(lat, lng) {
  if (!navigator.onLine) return null;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=10`
    );
    if (!res.ok) return null;
    const data = await res.json();
    const a = data.address || {};
    const name = a.city || a.town || a.village || a.county || a.state_district || a.state;
    return name || null;
  } catch {
    return null;
  }
}

export function playAlertChime(enabled = true) {
  if (!enabled) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    [740, 980, 740].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.16);
      gain.gain.setValueAtTime(0.08, now + i * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.16 + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.16);
      osc.stop(now + i * 0.16 + 0.15);
    });
  } catch {}
}
