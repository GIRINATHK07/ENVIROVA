# ENVIROVA — Real-Time AI Wildfire Command Center

**Live App (Vercel):** **[https://envirova.vercel.app](https://envirova.vercel.app)**  
**GitHub Repository:** **[https://github.com/GIRINATHK07/ENVIROVA](https://github.com/GIRINATHK07/ENVIROVA)**

[![Live on Vercel](https://img.shields.io/badge/Live%20App-envirova.vercel.app-10b981?style=for-the-badge&logo=vercel&logoColor=white)](https://envirova.vercel.app)
[![Supabase](https://img.shields.io/badge/Database-Supabase%20Realtime-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com)
[![NASA EONET](https://img.shields.io/badge/Live%20Fires-NASA%20EONET-ef4444?style=for-the-badge)](https://eonet.gsfc.nasa.gov)

**ENVIROVA** is a modern, offline-capable Progressive Web App (PWA) for real-time forest fire monitoring, AI wildfire risk prediction, automated GPS alerts, wind-driven spread simulation, smoke detection, safe emergency routing, and historical fire analysis.

## Key Features
1. **Satellite Fire Detection (NASA EONET + VIIRS / MODIS)** — Live global active wildfires via NASA EONET (`/api/live-fires.js`) plus VIIRS/MODIS anomalies synced in Supabase with pulsing map radar markers.
2. **GPS Monitor & AI Auto-Alert Engine** — Connect **Laptop GPS** (with automatic Wi-Fi/network fallback) or search **any city/forest** to inspect real-time **temperature, feels-like, humidity, soil moisture (0–9 cm), dew point, VPD, UV, pressure & elevation**. Automatically alerts stored phone numbers when:
   - **Temperature > 42°C AND Humidity < 30%**, OR
   - **AI Wildfire Risk Prediction > 80%**
   Supports Twilio/Webhook serverless dispatch (`/api/send-alert.js`), one-tap `sms:` links, browser notifications, and full Supabase logging.
3. **Live Forest Risk Heatmap** — Multi-ring thermal risk overlay with Tactical Dark, Satellite, and Terrain basemaps.
4. **Fire Spread Simulation** — Rothermel-inspired elliptical spread projections animated hour-by-hour (`1–12h`) based on wind speed, wind direction, humidity, slope, and fuel moisture.
5. **Smoke Detection Studio** — Real-time simulated watchtower plume detector, plus on-device HTML5 Canvas pixel analyzer for live webcam feeds and uploaded forest photos, alongside IoT smoke sensor logs.
6. **Rainfall Prediction & 24h Curve** — Open-Meteo 24-hour temperature/humidity curve and 7-day precipitation vs. fire-risk forecast.
7. **Forest Zone Prioritisation** — Ranked composite vulnerability table with visual risk bars and **`Scan All Zones Live`** parallel Open-Meteo sweeping.
8. **Emergency Route Finder** — Pure JS A* pathfinding computing safer corridors around active fires and downwind smoke plumes with exposure drop metrics.
9. **Offline Emergency Alerts (PWA)** — Service Worker shell caching (`envirova-v1.4.0`), offline alert queue with automatic Supabase sync, `sms:` native dispatch, downloadable SOS beacon JSON, and Offline Simulation toggle.
10. **Historical Fire Analysis** — Interactive Chart.js yearly burned-area & cause charts, year filter, recurring cluster map overlay, and CSV export.

### Real-Time & Hackathon Extras
- **Live Air Quality (Open-Meteo AQI API)** — Real US AQI, PM2.5, PM10, CO, NO₂ & Ozone
- **60-Second Auto-Sync Countdown (`LIVE · 60s`)** & **Live Telemetry Stream Ticker**
- **Supabase Realtime (`postgres_changes`)** live multi-device synchronization
- **Accurate Place Search** with plain-English friendly advice, **`°C / °F` toggle**, and **`Read Aloud` voice readout**
- **`Ctrl+K` Command Palette**, **Ranger Action Checklist**, **SITREP Export** (print / `.md`), and **Hackathon Pitch Demo Hub with Mobile QR Code**

## Live APIs Used (Zero Paid Keys Required)
- [NASA EONET v3](https://eonet.gsfc.nasa.gov/api/v3/events) — Real-time active global wildfires
- [Open-Meteo Forecast](https://open-meteo.com/) — Live temperature, humidity, wind, rainfall & 0–9 cm soil moisture
- [Open-Meteo Air Quality](https://open-meteo.com/en/docs/air-quality-api) — Live US AQI, PM2.5, PM10, CO, NO₂, Ozone
- [Open-Meteo Geocoding](https://open-meteo.com/en/docs/geocoding-api) — Instant city/forest coordinate lookup
- **Supabase Postgres + Realtime** — Persistent cloud database with Row Level Security (RLS)

## Optional Environment Variables for Silent Auto-SMS (Vercel)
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

> **Production Security Note:** Default RLS policies allow anonymous read/write so the hackathon command center works immediately without a login wall. Before multi-team production deployment, enable Supabase Auth and scope policies to `auth.uid()` / organization membership.

## Local Preview
```bash
python -m http.server 8080
```
Open `http://localhost:8080`.
