// Envirova Configuration & Domain Constants
export const ENVIROVA_CONFIG = {
  appName: 'Envirova',
  version: '2.4.0',
  supabaseUrl: 'https://jtulwwpqexmaanklhkxd.supabase.co',
  supabasePublishableKey: 'sb_publishable_if2oPbQzwxrbBb8oB05Ndw_aAk2uwLB',
  defaultThresholds: {
    tempC: 42,        // Trigger auto alert when temperature > 42°C
    humidityPct: 30,  // AND humidity < 30%
    riskScore: 80     // OR AI fire prediction score > 80%
  },
  autoMonitorIntervalMs: 5 * 60 * 1000 // Poll live GPS weather every 5 minutes
};

export const REGIONS = [
  { code: 'nilgiris', name: 'Western Ghats — Nilgiris', lat: 11.62, lng: 76.62, zoom: 10 },
  { code: 'corbett', name: 'Jim Corbett — Uttarakhand', lat: 29.53, lng: 78.77, zoom: 11 },
  { code: 'sierra', name: 'Sierra Nevada — California', lat: 39.98, lng: -120.89, zoom: 11 },
  { code: 'bluemountains', name: 'Blue Mountains — NSW', lat: -33.715, lng: 150.31, zoom: 11 },
  { code: 'all', name: 'Global Command View', lat: 18.0, lng: 25.0, zoom: 2 }
];

export const VEGETATION_OPTIONS = [
  { value: 'very_low', label: 'Very Low (Dry Grass / Drought)', moisturePct: 12, penalty: 20 },
  { value: 'low', label: 'Low (Seasonal Dry Scrub)', moisturePct: 26, penalty: 14 },
  { value: 'moderate', label: 'Moderate (Mixed Canopy)', moisturePct: 48, penalty: 7 },
  { value: 'high', label: 'High (Moist Rainforest)', moisturePct: 74, penalty: 0 }
];

export const BASEMAPS = {
  dark: {
    label: 'Tactical Dark',
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; OpenStreetMap &copy; CARTO'
  },
  satellite: {
    label: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri'
  },
  terrain: {
    label: 'Topo Terrain',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap &copy; OpenTopoMap'
  }
};

export const RISK_COLORS = {
  low: '#10b981',
  moderate: '#eab308',
  elevated: '#f59e0b',
  high: '#f97316',
  critical: '#ef4444'
};

export const EMERGENCY_CHECKLIST = [
  'Verify satellite hotspot confidence (>80%) & cross-check watchtower smoke feeds',
  'Broadcast automatic SMS/beacon warning to stored Range Officer numbers',
  'Stage firefighting crews on upwind ridge roads using Emergency Route Finder',
  'Alert nearby settlements within 5 km buffer if wind speed exceeds 25 km/h',
  'Switch handheld radios to Offline Mesh Relay channel if cellular towers degrade'
];
