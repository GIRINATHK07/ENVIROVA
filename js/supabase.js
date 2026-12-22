// Envirova Supabase Data Layer with Offline-Resilient Local Cache
import { ENVIROVA_CONFIG } from './config.js';

const LOCAL_PREFIX = 'envirova_cache_';
let client = null;
let supabaseReady = false;

export async function initSupabase() {
  if (client) return client;
  try {
    if (window.supabase && typeof window.supabase.createClient === 'function') {
      client = window.supabase.createClient(
        ENVIROVA_CONFIG.supabaseUrl,
        ENVIROVA_CONFIG.supabasePublishableKey
      );
      supabaseReady = true;
    }
  } catch (err) {
    console.warn('[Envirova] Supabase init warning:', err);
  }
  return client;
}

export function isSupabaseConnected() {
  return supabaseReady && !!client && navigator.onLine;
}

function saveLocal(table, data) {
  try { localStorage.setItem(LOCAL_PREFIX + table, JSON.stringify(data)); } catch {}
}

function loadLocal(table, fallback = []) {
  try {
    const raw = localStorage.getItem(LOCAL_PREFIX + table);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export async function fetchAllTables(forceOffline = false) {
  await initSupabase();
  if (forceOffline || !isSupabaseConnected()) {
    return {
      source: 'offline_cache',
      forestAreas: loadLocal('envirova_forest_areas', []),
      contacts: loadLocal('envirova_alert_contacts', []),
      alerts: loadLocal('envirova_alerts', []),
      hotspots: loadLocal('envirova_hotspots', []),
      smokeEvents: loadLocal('envirova_smoke_events', []),
      historicalFires: loadLocal('envirova_historical_fires', [])
    };
  }

  try {
    const [areasRes, contactsRes, alertsRes, hotspotsRes, smokeRes, histRes] = await Promise.all([
      client.from('envirova_forest_areas').select('*').order('last_risk_score', { ascending: false, nullsFirst: false }),
      client.from('envirova_alert_contacts').select('*').order('created_at', { ascending: false }),
      client.from('envirova_alerts').select('*').order('created_at', { ascending: false }).limit(50),
      client.from('envirova_hotspots').select('*').order('detected_at', { ascending: false }).limit(80),
      client.from('envirova_smoke_events').select('*').order('created_at', { ascending: false }).limit(40),
      client.from('envirova_historical_fires').select('*').order('year', { ascending: false }).limit(100)
    ]);

    const forestAreas = areasRes.data || loadLocal('envirova_forest_areas', []);
    const contacts = contactsRes.data || loadLocal('envirova_alert_contacts', []);
    const alerts = alertsRes.data || loadLocal('envirova_alerts', []);
    const hotspots = hotspotsRes.data || loadLocal('envirova_hotspots', []);
    const smokeEvents = smokeRes.data || loadLocal('envirova_smoke_events', []);
    const historicalFires = histRes.data || loadLocal('envirova_historical_fires', []);

    saveLocal('envirova_forest_areas', forestAreas);
    saveLocal('envirova_alert_contacts', contacts);
    saveLocal('envirova_alerts', alerts);
    saveLocal('envirova_hotspots', hotspots);
    saveLocal('envirova_smoke_events', smokeEvents);
    saveLocal('envirova_historical_fires', historicalFires);

    const hasError = [areasRes, contactsRes, alertsRes, hotspotsRes, smokeRes, histRes].some((r) => r.error);
    return {
      source: hasError ? 'partial_cache' : 'supabase_live',
      forestAreas,
      contacts,
      alerts,
      hotspots,
      smokeEvents,
      historicalFires
    };
  } catch (err) {
    console.warn('[Envirova] Fetch error, falling back to cache:', err);
    return {
      source: 'offline_cache',
      forestAreas: loadLocal('envirova_forest_areas', []),
      contacts: loadLocal('envirova_alert_contacts', []),
      alerts: loadLocal('envirova_alerts', []),
      hotspots: loadLocal('envirova_hotspots', []),
      smokeEvents: loadLocal('envirova_smoke_events', []),
      historicalFires: loadLocal('envirova_historical_fires', [])
    };
  }
}

export async function insertRow(table, payload, forceOffline = false) {
  await initSupabase();
  if (!forceOffline && isSupabaseConnected()) {
    const { data, error } = await client.from(table).insert(payload).select().single();
    if (!error && data) {
      const current = loadLocal(table, []);
      saveLocal(table, [data, ...current]);
      return { data, synced: true };
    }
    console.warn(`[Envirova] Insert into ${table} failed:`, error);
  }
  const localRow = {
    id: `local-${crypto.randomUUID ? crypto.randomUUID() : Date.now()}`,
    created_at: new Date().toISOString(),
    ...payload,
    _localOnly: true
  };
  const current = loadLocal(table, []);
  saveLocal(table, [localRow, ...current]);
  return { data: localRow, synced: false };
}

export async function updateRow(table, id, patch, forceOffline = false) {
  await initSupabase();
  if (!forceOffline && isSupabaseConnected() && !String(id).startsWith('local-')) {
    const { data, error } = await client.from(table).update(patch).eq('id', id).select().single();
    if (!error && data) {
      const current = loadLocal(table, []);
      saveLocal(table, current.map((r) => (r.id === id ? data : r)));
      return { data, synced: true };
    }
  }
  const current = loadLocal(table, []);
  let updated = null;
  saveLocal(table, current.map((r) => {
    if (r.id === id) { updated = { ...r, ...patch }; return updated; }
    return r;
  }));
  return { data: updated, synced: false };
}

export async function deleteRow(table, id, forceOffline = false) {
  await initSupabase();
  if (!forceOffline && isSupabaseConnected() && !String(id).startsWith('local-')) {
    const { error } = await client.from(table).delete().eq('id', id);
    if (!error) {
      const current = loadLocal(table, []);
      saveLocal(table, current.filter((r) => r.id !== id));
      return { ok: true, synced: true };
    }
  }
  const current = loadLocal(table, []);
  saveLocal(table, current.filter((r) => r.id !== id));
  return { ok: true, synced: false };
}

export async function subscribeToEnvirovaChanges(onChange) {
  await initSupabase();
  if (!isSupabaseConnected() || typeof client.channel !== 'function') return null;
  try {
    const channel = client
      .channel('envirova-live-stream')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'envirova_alerts' }, (p) => onChange('alerts', p))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'envirova_hotspots' }, (p) => onChange('hotspots', p))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'envirova_smoke_events' }, (p) => onChange('smoke', p))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'envirova_forest_areas' }, (p) => onChange('zones', p))
      .subscribe();
    return channel;
  } catch {
    return null;
  }
}
