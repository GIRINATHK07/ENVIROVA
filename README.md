# ENVIROVA — Forest Fire Command Center

**Envirova** is a modern, tactical Progressive Web App (PWA) for forest fire monitoring, AI wildfire risk prediction, automated GPS alerts, wind-driven spread simulation, smoke detection, safe emergency routing, offline alerts, and Supabase-backed historical analysis.

## Key Features
1. **Satellite Fire Detection (VIIRS / MODIS)** — Interactive map markers with pulsing radar rings, confidence scores, brightness temperature (K), FRP (MW), satellite filters, and Supabase persistence.
2. **GPS Monitor & AI Auto-Alert Engine** — Add monitored forest areas using device GPS, map click, or coordinates. Live weather is fetched from Open-Meteo (zero API key required), and automatic alerts trigger whenever:
   - **Temperature > 42°C AND Humidity < 30%**, OR
   - **AI Wildfire Risk Prediction > 80%**
   Stored emergency phone numbers receive alerts via `/api/send-alert` (Twilio SMS / Webhook when configured) or one-tap `sms:` dispatch, with full Supabase logging.
3. **Live Forest Risk Heatmap** — Multi-ring thermal risk overlay and zone circles with Dark, Satellite, and Terrain basemaps.
4. **Fire Spread Simulation** — Rothermel-inspired elliptical spread projections animated hour-by-hour based on wind speed, wind direction, humidity, slope, and fuel moisture.
5. **Smoke Detection Studio** — Real-time simulated watchtower plume detector, plus on-device HTML5 Canvas pixel analyzer for live webcam feeds and uploaded forest photos, alongside IoT smoke sensor logs.
6. **Rainfall Prediction** — Live 7-day Open-Meteo precipitation forecast correlated with projected fire risk.
7. **Forest Zone Prioritisation** — Ranked composite vulnerability table combining AI risk, slope, active hotspots, settlement distance, and historical fire counts.
8. **Emergency Route Finder** — Pure JS A* pathfinding computing safer corridors around active fires and downwind smoke plumes with risk reduction metrics.
9. **Offline Emergency Alerts & PWA** — Service Worker shell caching, local offline alert queue with automatic Supabase sync when back online, `sms:` native dispatch, browser notifications, and downloadable SOS beacon JSON.
10. **Historical Fire Analysis** — Interactive Chart.js yearly burned-area & cause charts, year filter, recurring cluster map overlay, and CSV export.

### Extra Features
- **Command Palette (`Ctrl+K`)** for instant navigation and actions
- **Tactical AI Briefing** & **Ranger Action Checklist**
- **SITREP Export** (print-ready & Markdown `.md` download)
- **Estimated Air Quality / PM2.5** smoke dispersion readout
- **Offline Simulation Mode** toggle for field testing

## Environment Variables for Silent Auto-SMS (Vercel)
By default, alerts log directly to Supabase and prepare one-tap `sms:` dispatch links. To enable silent server-side SMS delivery via `/api/send-alert`, add these env vars in **Vercel → Project Settings → Environment Variables**:
- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_FROM_NUMBER`
*(Or set `ALERT_WEBHOOK_URL` to forward JSON payloads to MSG91 / Fast2SMS / Make / Discord / Slack.)*

## Supabase Tables
All tables are cleanly namespaced with `envirova_` and have Row Level Security (RLS) enabled:
- `envirova_forest_areas`
- `envirova_alert_contacts`
- `envirova_alerts`
- `envirova_hotspots`
- `envirova_smoke_events`
- `envirova_historical_fires`

> **Production Security Note:** The default RLS policies allow anonymous read/write so the command center works immediately without a login wall. Before deploying for multi-team production use, enable Supabase Auth and scope policies to `auth.uid()` / organization membership.

## Local Preview
```bash
python -m http.server 8080
```
Open `http://localhost:8080`.
