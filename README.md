# LANDguard3 — AI-Based Early Warning & Landslide Risk Monitoring System (PS 26001)

A real-time, full-stack **3D Globe GIS + AI/ML Landslide Early Warning System** tailored for India's **North Eastern Region (NER)** — Assam, Meghalaya, Arunachal Pradesh, Nagaland, Manipur, Mizoram, Tripura, and Sikkim.

## Quick Start (Zero Dependencies!)

```bash
cd /Users/abhishekmac/Desktop/landslide
python3 server.py
```

Then open **http://localhost:8080** in your browser.

No `npm`, no `node_modules`, no `pip install` needed — all frontend libraries (`MapLibre GL JS v5`, `Chart.js`, `Lucide`, `jsPDF`, `jsPDF-AutoTable`) are bundled locally in `static/vendor/` and the backend uses pure Python standard library (`http.server`, `sqlite3`) with a real trained **Random Forest Regressor Ensemble** (`ml_engine.py`).

## Key Capabilities

1. **Interactive 3D Globe & Risk Heatmap (`MapLibre GL JS v5`)**
   - Seamless cosmic 3D globe → photorealistic **Satellite** (`Esri World Imagery`) & **Dark Vector** (`CARTO Dark Matter`) basemaps
   - Live dynamic landslide **Risk Heatmap** across 20 high-risk NER corridors & community field reports
   - **Weather Forecast Timeline (`Past → Today → +24h → +48h → +72h`)** that dynamically recalculates ML risk, rainfall load, soil saturation, highway statuses, and heatmap density

2. **Real Trained Random Forest ML Engine (`ml_engine.py`)**
   - 28-tree ensemble trained on 1,400 geophysically grounded NER slope samples incorporating **Infinite-Slope Factor of Safety (FS)**, rainfall intensity-duration thresholds, soil moisture saturation, NDVI vegetation cohesion, lithology weakness, hill-cutting stress, curvature, and historical GSI counts
   - **94.3% Accuracy · 95.5% Recall · F1 88.7% · R² 0.915 · MAE 5.29**
   - Transparent **Explainable AI** feature contribution breakdown inside the Terrain Inspector & PDF reports

3. **Safe Route Planner & PDF Export**
   - Autocomplete search powered by a built-in 50+ town NER Gazetteer + live OpenStreetMap Nominatim
   - Live **OSRM** road geometry routing (with offline curved mountain corridor fallback)
   - Glowing color-coded risk segments (green safe / amber caution / red critical)
   - One-click **Export PDF** (`Safe Route Planning Risk Report` & `Terrain Inspection Report`)

4. **Field Incident Reporting with Geo-Tagged Photo/Video & Offline Sync**
   - Pin exact GPS coordinates directly on the 3D globe
   - Upload geo-tagged photos or videos (stored in `uploads/`)
   - Built-in **Service Worker (`sw.js`)**, `localStorage` caching, and **Simulated Offline Mode** toggle so reports queue locally and auto-sync when connectivity returns

5. **Command & Predictive Dashboard + Multilingual Early Warning Broadcast**
   - 72h weather-linked forecast chart, severity distribution, 8-state risk exposure, and ML feature importance
   - Highway **Road Connectivity Status** (`Open` / `Restricted` / `Blocked`)
   - **Emergency Response Prioritization Matrix** ranked by risk + affected population + road blockage
   - Live **IoT Sensor Telemetry** (soil moisture, rain gauge, inclinometer/tilt, pore water pressure)
   - Automated **Multilingual SMS/App Alert Broadcast** in **English, हिन्दी, অসমীয়া, বাংলা, नेपाली, and Mizo**
   - Context-aware **LANDguard3 AI Advisor** chat with **Speak (TTS)** and **Copy** controls
