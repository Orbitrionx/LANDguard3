# -*- coding: utf-8 -*-
"""
LANDguard3 (Problem Statement 26001) — Zero-dependency Python HTTP + REST API Server.
Serves the 3D Globe GIS web app, Real Random Forest ML inference, SQLite persistence,
geo-tagged photo/video uploads, Open-Meteo weather & OSRM routing with offline fallbacks.
"""

import base64
import json
import math
import mimetypes
import os
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import db
from ml_engine import ENGINE
from ner_data import (
    DATA_FEEDS,
    IOT_SENSORS,
    NER_CENTER,
    NER_GAZETTEER,
    NER_HOTSPOTS,
    SMS_TEMPLATES,
    SUPPORTED_LANGUAGES,
    TIMELINE_STEPS,
)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

ALLOWED_UPLOAD_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp4", ".webm", ".mov"}
TIMELINE_MAP = {t["id"]: t for t in TIMELINE_STEPS}


def _haversine_km(lat1, lng1, lat2, lng2):
    R = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(min(1.0, a)))


def _nearest_hotspot(lat, lng):
    best = None
    best_d = 1e9
    for h in NER_HOTSPOTS:
        d = _haversine_km(lat, lng, h["lat"], h["lng"])
        if d < best_d:
            best_d = d
            best = h
    return best, best_d


def _http_get_json(url, timeout=3.5):
    req = urllib.request.Request(url, headers={"User-Agent": "LANDguard3-26001/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _fetch_live_weather(lat, lng):
    """Fetch live precipitation, elevation, and soil moisture from Open-Meteo (cached 30m)."""
    key = f"wx:{round(lat, 2)}:{round(lng, 2)}"
    cached = db.get_cache(key, max_age_seconds=1800)
    if cached:
        return cached

    url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={lat:.4f}&longitude={lng:.4f}"
        "&hourly=precipitation,soil_moisture_0_to_7cm&forecast_days=4&timezone=auto"
    )
    try:
        data = _http_get_json(url, timeout=2.8)
        hourly = data.get("hourly", {})
        precip = hourly.get("precipitation", []) or []
        sm = hourly.get("soil_moisture_0_to_7cm", []) or []
        elev = data.get("elevation")

        if precip:
            rain_4h = sum(x or 0 for x in precip[20:24]) if len(precip) >= 24 else sum(x or 0 for x in precip[:4])
            rain_24h = sum(x or 0 for x in precip[:24])
            sm_now = sm[12] if len(sm) > 12 and sm[12] is not None else 0.34
            # Volumetric soil moisture (0.10–0.55) mapped to saturation %
            moisture_pct = max(22.0, min(98.0, (sm_now / 0.50) * 100.0))
            res = {
                "source": "Open-Meteo Live",
                "rainfall_4h": round(rain_4h, 1),
                "rainfall_24h": round(rain_24h, 1),
                "soil_moisture": round(moisture_pct, 0),
                "elevation_m": round(elev, 0) if elev is not None else None,
            }
            db.set_cache(key, res)
            return res
    except Exception:
        pass
    return None


def _score_terrain_point(lat, lng, timeline=0, name=None, use_live_weather=True):
    tl = TIMELINE_MAP.get(int(timeline), TIMELINE_MAP[0])
    nearest, dist_km = _nearest_hotspot(lat, lng)

    # Blend geophysical parameters smoothly from nearest NER reference node
    if dist_km <= 85 and nearest:
        w = max(0.25, 1.0 - dist_km / 110.0)
        base_slope = nearest["slope_deg"] * w + 22.0 * (1 - w)
        base_rain4 = nearest["base_rainfall_4h"] * w + 30.0 * (1 - w)
        base_rain24 = nearest["base_rainfall_24h"] * w + 62.0 * (1 - w)
        base_moist = nearest["base_soil_moisture"] * w + 58.0 * (1 - w)
        elev = nearest["elevation_m"]
        ndvi = nearest["ndvi"]
        lith = nearest["lithology_risk"]
        rcut = nearest["road_cut_factor"]
        hist = nearest["historical_events"] if dist_km < 35 else max(2, int(nearest["historical_events"] * w))
        curv = nearest["curvature"]
        state = nearest["state"]
        highway = nearest["highway"]
        nearest_unit = nearest["nearest_unit"]
        road_status = nearest["road_status"]
        inferred_name = name or (nearest["name"] if dist_km < 10 else f"Slope Zone near {nearest['district']}")
    else:
        # Deterministic terrain synthesis for arbitrary globe/India points
        seed_val = abs(math.sin(lat * 12.9898 + lng * 78.233))
        in_himalaya = (22.0 <= lat <= 36.0 and 73.0 <= lng <= 97.5)
        base_slope = (24.0 + seed_val * 21.0) if in_himalaya else (6.0 + seed_val * 16.0)
        base_rain4 = (28.0 + seed_val * 55.0) if in_himalaya else (8.0 + seed_val * 30.0)
        base_rain24 = base_rain4 * 2.15
        base_moist = (56.0 + seed_val * 32.0) if in_himalaya else (32.0 + seed_val * 35.0)
        elev = round((450 + seed_val * 2100) if in_himalaya else (80 + seed_val * 420))
        ndvi = round(0.38 + (1.0 - seed_val) * 0.35, 2)
        lith = round(0.55 + seed_val * 0.35 if in_himalaya else 0.35 + seed_val * 0.25, 2)
        rcut = round(0.5 + seed_val * 0.35 if in_himalaya else 0.25 + seed_val * 0.3, 2)
        hist = int(4 + seed_val * 14) if in_himalaya else int(seed_val * 4)
        curv = round(-0.08 - seed_val * 0.32, 2)
        state = "Himalayan Belt" if in_himalaya else "Regional Terrain"
        highway = "Nearest Corridor"
        nearest_unit = "State Disaster Response Force (SDRF)"
        road_status = "Open"
        inferred_name = name or f"Terrain Pin ({lat:.3f}, {lng:.3f})"

    # Optionally enrich with live Open-Meteo telemetry (keep base NER monsoon floor for demo realism if live is dry)
    data_source = "Cached Telemetry"
    if use_live_weather:
        live = _fetch_live_weather(lat, lng)
        if live:
            data_source = "Live Weather + RF ML"
            if live.get("elevation_m") is not None:
                elev = live["elevation_m"]
            # Blend live weather with seasonal baseline when live rainfall is very light
            if live["rainfall_24h"] >= 10:
                base_rain4 = live["rainfall_4h"]
                base_rain24 = live["rainfall_24h"]
                base_moist = max(base_moist * 0.35 + live["soil_moisture"] * 0.65, live["soil_moisture"])
            else:
                data_source = "IMD Baseline + RF ML"

    # Deterministic small location variance so every clicked spot feels unique
    micro = (math.sin(lat * 47.3) * math.cos(lng * 39.1)) * 0.08
    rain4 = max(0.0, round(base_rain4 * tl["rain_mult"] * (1.0 + micro), 1))
    rain24 = max(0.0, round(base_rain24 * tl["rain_mult"] * (1.0 + micro), 1))
    moisture = max(18.0, min(99.0, round(base_moist + tl["moisture_delta"] + micro * 15.0)))
    slope = round(max(2.0, min(62.0, base_slope + micro * 10.0)), 1)

    pred = ENGINE.predict(
        slope_deg=slope,
        rainfall_4h=rain4,
        rainfall_24h=rain24,
        soil_moisture=moisture,
        ndvi=ndvi,
        lithology_risk=lith,
        road_cut_factor=rcut,
        historical_events=hist,
        elevation_m=elev,
        curvature=curv,
    )

    return {
        "name": inferred_name,
        "state": state,
        "highway": highway,
        "lat": round(lat, 5),
        "lng": round(lng, 5),
        "elevation_m": int(elev),
        "slope_deg": slope,
        "rainfall_4h": rain4,
        "rainfall_24h": rain24,
        "soil_moisture": int(moisture),
        "ndvi": round(ndvi, 2),
        "historical_events": int(hist),
        "nearest_unit": nearest_unit,
        "road_status": road_status,
        "data_source": data_source,
        "timeline": tl["label"],
        **pred,
    }


def _score_all_zones(timeline=0):
    tl = TIMELINE_MAP.get(int(timeline), TIMELINE_MAP[0])
    results = []
    for h in NER_HOTSPOTS:
        rain4 = round(max(0.0, h["base_rainfall_4h"] * tl["rain_mult"]), 1)
        rain24 = round(max(0.0, h["base_rainfall_24h"] * tl["rain_mult"]), 1)
        moisture = int(max(20, min(99, round(h["base_soil_moisture"] + tl["moisture_delta"]))))
        pred = ENGINE.predict(
            slope_deg=h["slope_deg"],
            rainfall_4h=rain4,
            rainfall_24h=rain24,
            soil_moisture=moisture,
            ndvi=h["ndvi"],
            lithology_risk=h["lithology_risk"],
            road_cut_factor=h["road_cut_factor"],
            historical_events=h["historical_events"],
            elevation_m=h["elevation_m"],
            curvature=h["curvature"],
        )
        # Dynamically shift road status slightly at peak forecast windows
        rstatus = h["road_status"]
        if pred["risk_score"] >= 82:
            rstatus = "Blocked"
        elif pred["risk_score"] >= 66 and rstatus == "Open":
            rstatus = "Restricted"

        results.append({
            **h,
            "rainfall_4h": rain4,
            "rainfall_24h": rain24,
            "soil_moisture": moisture,
            "road_status": rstatus,
            "timeline": tl["label"],
            **pred,
        })
    results.sort(key=lambda z: z["risk_score"], reverse=True)
    return results


def _build_route_geometry(start, end):
    """Fetch real road geometry via OSRM, with curvy mountain-corridor fallback."""
    url = (
        f"https://router.project-osrm.org/route/v1/driving/"
        f"{start['lng']},{start['lat']};{end['lng']},{end['lat']}?overview=full&geometries=geojson"
    )
    try:
        data = _http_get_json(url, timeout=4.0)
        routes = data.get("routes", [])
        if routes:
            r = routes[0]
            coords = r["geometry"]["coordinates"]  # [[lng, lat], ...]
            dist_km = round(r["distance"] / 1000.0, 1)
            dur_min = round(r["duration"] / 60.0, 0)
            return coords, dist_km, dur_min, "OSRM Live Routing"
    except Exception:
        pass

    # Fallback: curved interpolated mountain highway path passing near nearby hotspots
    straight_km = _haversine_km(start["lat"], start["lng"], end["lat"], end["lng"])
    dist_km = round(straight_km * 1.42, 1)
    dur_min = round(dist_km * 1.9, 0)
    steps = max(24, min(65, int(straight_km * 0.45)))
    coords = []
    # Add gentle realistic mountain curve orthogonal to vector
    dlat = end["lat"] - start["lat"]
    dlng = end["lng"] - start["lng"]
    perp_lat = -dlng * 0.08
    perp_lng = dlat * 0.08
    for i in range(steps + 1):
        t = i / steps
        sway = math.sin(t * math.pi) * 0.65 + math.sin(t * math.pi * 3.0) * 0.18 + math.sin(t * math.pi * 7.0) * 0.06
        lat = start["lat"] + dlat * t + perp_lat * sway
        lng = start["lng"] + dlng * t + perp_lng * sway
        coords.append([round(lng, 5), round(lat, 5)])
    return coords, dist_km, dur_min, "Offline Corridor Estimate"


def _analyze_route(start, end, timeline=0):
    coords, dist_km, dur_min, source = _build_route_geometry(start, end)
    # Sample ~16-24 evenly spaced corridor checkpoints
    n_samples = min(22, max(10, len(coords) // 4))
    step_idx = max(1, (len(coords) - 1) / max(1, n_samples - 1))
    sample_indices = sorted(set(min(len(coords) - 1, int(round(i * step_idx))) for i in range(n_samples)))

    # Score sampled points quickly (no per-point external weather calls to stay snappy!)
    points = []
    cum_dist = 0.0
    prev_c = coords[0]
    for idx in sample_indices:
        c = coords[idx]
        cum_dist += _haversine_km(prev_c[1], prev_c[0], c[1], c[0])
        prev_c = c
        scored = _score_terrain_point(c[1], c[0], timeline=timeline, use_live_weather=False)
        points.append({
            "index": idx,
            "distance_km": round(cum_dist * (dist_km / max(0.1, _haversine_km(coords[0][1], coords[0][0], coords[-1][1], coords[-1][0]) * 1.15)), 1) if source == "Offline Corridor Estimate" else round(cum_dist, 1),
            "lat": c[1],
            "lng": c[0],
            "name": scored["name"],
            "slope_deg": scored["slope_deg"],
            "rainfall_4h": scored["rainfall_4h"],
            "soil_moisture": scored["soil_moisture"],
            "risk_score": scored["risk_score"],
            "risk_level": scored["risk_level"],
            "factor_of_safety": scored["factor_of_safety"],
            "recommended_action": scored["recommended_action"],
            "ai_suggestion": scored["ai_suggestion"],
        })

    # Re-normalize last distance to match total
    if points and points[-1]["distance_km"] > 0:
        scale = dist_km / points[-1]["distance_km"]
        for p in points:
            p["distance_km"] = round(p["distance_km"] * scale, 1)

    # Build risk-colored GeoJSON LineString segments
    segments = []
    for i in range(len(sample_indices) - 1):
        a = sample_indices[i]
        b = sample_indices[i + 1]
        seg_coords = coords[a : b + 1]
        seg_risk = max(points[i]["risk_score"], points[i + 1]["risk_score"])
        color = "#ef4444" if seg_risk >= 70 else ("#f59e0b" if seg_risk >= 50 else "#22d3a6")
        segments.append({
            "type": "Feature",
            "properties": {
                "risk_score": seg_risk,
                "level": "Critical" if seg_risk >= 70 else ("Moderate" if seg_risk >= 50 else "Low"),
                "color": color,
            },
            "geometry": {"type": "LineString", "coordinates": seg_coords},
        })

    max_risk = max((p["risk_score"] for p in points), default=0.0)
    avg_risk = round(sum(p["risk_score"] for p in points) / max(1, len(points)), 1)
    high_risk_stops = sorted([p for p in points if p["risk_score"] >= 58], key=lambda x: x["risk_score"], reverse=True)

    return {
        "origin": start.get("name", f"{start['lat']:.3f}, {start['lng']:.3f}"),
        "destination": end.get("name", f"{end['lat']:.3f}, {end['lng']:.3f}"),
        "source": source,
        "total_distance_km": dist_km,
        "estimated_duration_min": int(dur_min),
        "max_risk_score": max_risk,
        "avg_risk_score": avg_risk,
        "overall_status": "Avoid / High Risk" if max_risk >= 72 else ("Caution Advised" if max_risk >= 52 else "Safe to Travel"),
        "coordinates": coords,
        "segments": {"type": "FeatureCollection", "features": segments},
        "checkpoints": points,
        "risk_warnings": high_risk_stops[:8],
    }


def _live_sensors():
    rng = random.Random(int(time.time() // 8))
    out = []
    for s in IOT_SENSORS:
        nearest, _ = _nearest_hotspot(s["lat"], s["lng"])
        sm = min(99, max(35, int((nearest["base_soil_moisture"] if nearest else 72) + rng.randint(-3, 4))))
        rain = round(max(0.0, (nearest["base_rainfall_4h"] if nearest else 35.0) * 0.28 + rng.uniform(-2.0, 4.5)), 1)
        tilt = round(max(0.1, (sm - 50) * 0.08 + rng.uniform(-0.2, 0.5)), 2)
        pore = round(max(12.0, sm * 0.92 + rng.uniform(-4.0, 6.0)), 1)
        status = "Alert" if (sm >= 88 or tilt >= 3.2) else ("Warning" if sm >= 78 else "Online")
        out.append({
            **s,
            "soil_moisture_pct": sm,
            "rain_mm_hr": rain,
            "tilt_deg": tilt,
            "pore_pressure_kpa": pore,
            "status": status,
        })
    return out


def _generate_chat_reply(message, context, timeline=0):
    q = (message or "").lower().strip()
    loc_name = context.get("name") or "the selected NER zone"
    score = context.get("risk_score")
    level = context.get("risk_level") or "Moderate"
    slope = context.get("slope_deg")
    rain = context.get("rainfall_4h")
    rain24 = context.get("rainfall_24h")
    moist = context.get("soil_moisture")
    fs = context.get("factor_of_safety")
    highway = context.get("highway") or "the highway corridor"
    unit = context.get("nearest_unit") or "local SDRF/NDRF teams"

    if any(k in q for k in ["why", "explain", "score", "high risk", "cause", "factor"]):
        if score is not None:
            return (
                f"**Risk Analysis — {loc_name} ({score}/100, {level})**\n\n"
                f"Our Random Forest model (`RF-NER-v2.6`) calculates a **{score}/100** landslide susceptibility score "
                f"with an estimated **Factor of Safety (FS) of {fs}** ({'unstable < 1.0' if fs and fs < 1.0 else ('marginal 1.0–1.3' if fs and fs < 1.3 else 'stable > 1.3')}).\n\n"
                f"• **Rainfall Load:** {rain} mm (4h) / {rain24} mm (24h) — increases pore water pressure rapidly.\n"
                f"• **Soil Moisture:** {moist}% saturation — reduces effective normal stress along the slip plane.\n"
                f"• **Slope Gradient:** {slope}° — fragile hill-cut terrain accelerates gravitational shear.\n\n"
                f"**Recommended Action:** {context.get('recommended_action', 'Monitor closely and clear slope drains.')}"
            )
        return (
            "Click any location on the 3D globe or select a hotspot corridor so I can break down its exact "
            "Random Forest risk score, Factor of Safety, rainfall intensity, and soil moisture drivers."
        )

    if any(k in q for k in ["action", "emergency", "authority", "evacuat", "sop", "district", "admin", "ndrf"]):
        return (
            f"**Emergency Response Protocol — {loc_name}**\n\n"
            f"1. **Traffic Control:** Restrict heavy vehicles on **{highway}** and position barricades before steep cut faces.\n"
            f"2. **Force Mobilization:** Put **{unit}** on standby with earth-moving equipment (JCB/wheel loader).\n"
            f"3. **Early Warning Broadcast:** Trigger multilingual SMS/App alerts (EN/HI/AS/BN/NE/Mizo) to downhill villages and travelers via the broadcast button.\n"
            f"4. **Shelter Prep:** Open pre-identified school/community relief camps for households below concave slope gullies.\n"
            f"5. **Helplines:** State Emergency Operation Centre `1070` | National Emergency `112`."
        )

    if any(k in q for k in ["route", "detour", "road", "travel", "safe", "highway"]):
        zones = _score_all_zones(timeline)
        blocked = [z for z in zones if z["road_status"] == "Blocked"][:3]
        b_list = ", ".join(f"{z['highway']} ({z['district']})" for z in blocked) or "none currently blocked"
        return (
            f"**Road Connectivity & Safe Travel Advisory**\n\n"
            f"• **Currently Blocked / Critical Corridors:** {b_list}.\n"
            f"• Open the **Safe Route Planner** on the left rail to scan any origin–destination corridor for red/amber risk checkpoints and export a PDF brief.\n"
            f"• Avoid night travel across steep hill-cut stretches when 4h rainfall exceeds 50 mm or soil moisture crosses 82%."
        )

    if any(k in q for k in ["forecast", "weather", "rain", "72", "tomorrow", "48"]):
        return (
            f"**72-Hour Weather-Linked Risk Outlook**\n\n"
            f"Drag the **Weather Forecast** slider at the top right (`Past → Today → +24h → +48h → +72h`) to simulate rainfall & saturation shifts across the entire globe.\n\n"
            f"• **+24h Window:** Rainfall rises ~26%, pushing several Restricted highways toward Critical.\n"
            f"• **+48h Peak:** Soil saturation climbs +10%, creating the highest failure probability window.\n"
            f"• **+72h Easing:** Gradual drainage reduces active triggering load."
        )

    if any(k in q for k in ["offline", "network", "sms", "model", "ml", "accuracy"]):
        m = ENGINE.metrics
        return (
            f"**System Intelligence & Offline Resilience**\n\n"
            f"• **ML Model:** {m['model_type']} ({m['n_trees']} trees), **{m['accuracy']}%** accuracy, **F1 {m['f1_score']}%**, R² **{m['r2']}**, MAE **{m['mae']}**.\n"
            f"• **Offline Field Sync:** Citizens & officials can submit geo-tagged photos/videos without internet; reports queue locally and auto-sync when connectivity returns.\n"
            f"• **Multilingual Warnings:** Instant alert translations in English, Hindi, Assamese, Bengali, Nepali, and Mizo."
        )

    return (
        f"I'm **LANDguard3 AI**, monitoring **{len(NER_HOTSPOTS)} high-risk NER corridors** across all 8 states"
        + (f" (focused on **{loc_name}**, risk **{score}/100**)." if score is not None else ".")
        + "\n\nAsk me:\n• *Why is this location high risk?*\n• *What emergency actions should district admin take?*\n• *Which highways are currently blocked?*\n• *Show the 72h weather risk outlook*"
    )


class LANDguard3Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Keep console logs concise
        pass

    def _send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path, content_type=None):
        if not os.path.isfile(path):
            self.send_error(404, "Not found")
            return
        if not content_type:
            content_type, _ = mimetypes.guess_type(path)
            content_type = content_type or "application/octet-stream"
        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "public, max-age=300" if "/vendor/" in path else "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(min(length, 25 * 1024 * 1024))  # 25 MB cap for photo/video upload
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/" or path == "/index.html":
            return self._send_file(os.path.join(STATIC_DIR, "index.html"), "text/html; charset=utf-8")
        if path == "/sw.js":
            return self._send_file(os.path.join(STATIC_DIR, "sw.js"), "application/javascript; charset=utf-8")
        if path == "/manifest.json":
            return self._send_file(os.path.join(STATIC_DIR, "manifest.json"), "application/manifest+json")
        if path.startswith("/static/"):
            rel = os.path.normpath(path[len("/static/"):])
            if rel.startswith(".."):
                return self.send_error(403)
            return self._send_file(os.path.join(STATIC_DIR, rel))
        if path.startswith("/uploads/"):
            rel = os.path.normpath(path[len("/uploads/"):])
            if rel.startswith(".."):
                return self.send_error(403)
            return self._send_file(os.path.join(UPLOAD_DIR, rel))

        if path == "/api/config":
            return self._send_json({
                "ner_center": NER_CENTER,
                "timelines": TIMELINE_STEPS,
                "languages": SUPPORTED_LANGUAGES,
                "sms_templates": SMS_TEMPLATES,
                "data_feeds": DATA_FEEDS,
                "ml_metrics": ENGINE.metrics,
                "feature_importance": ENGINE.feature_importance,
            })

        if path == "/api/zones":
            tl = int(qs.get("timeline", ["0"])[0])
            return self._send_json({"timeline": tl, "zones": _score_all_zones(tl)})

        if path == "/api/inspect":
            try:
                lat = float(qs.get("lat", [str(NER_CENTER["lat"])])[0])
                lng = float(qs.get("lng", [str(NER_CENTER["lng"])])[0])
            except ValueError:
                return self._send_json({"error": "Invalid coordinates"}, 400)
            tl = int(qs.get("timeline", ["0"])[0])
            name = qs.get("name", [None])[0]
            return self._send_json(_score_terrain_point(lat, lng, timeline=tl, name=name, use_live_weather=True))

        if path == "/api/geocode":
            q = (qs.get("q", [""])[0] or "").strip().lower()
            if not q:
                return self._send_json({"results": NER_GAZETTEER[:12]})
            local = [g for g in NER_GAZETTEER if q in g["name"].lower() or q in g["state"].lower()][:8]
            if len(local) >= 3 or len(q) < 3:
                return self._send_json({"results": local, "source": "NER Gazetteer"})
            try:
                url = f"https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=in&q={urllib.parse.quote(q)}"
                remote = _http_get_json(url, timeout=2.5)
                merged = list(local)
                seen = {m["name"].lower() for m in merged}
                for r in remote:
                    nm = r.get("display_name", "").split(",")[0:3]
                    label = ", ".join(p.strip() for p in nm if p.strip())
                    if label.lower() not in seen:
                        merged.append({"name": label, "lat": float(r["lat"]), "lng": float(r["lon"]), "state": "India"})
                        seen.add(label.lower())
                return self._send_json({"results": merged[:8], "source": "Gazetteer + OSM"})
            except Exception:
                return self._send_json({"results": local, "source": "NER Gazetteer (Offline)"})

        if path == "/api/incidents":
            return self._send_json({"incidents": db.list_incidents(120)})

        if path == "/api/hotspots":
            return self._send_json({"hotspots": db.list_hotspots()})

        if path == "/api/sensors":
            return self._send_json({"sensors": _live_sensors(), "timestamp": time.strftime("%H:%M:%S")})

        if path == "/api/alerts":
            return self._send_json({"alerts": db.list_alerts(60)})

        if path == "/api/dashboard":
            tl = int(qs.get("timeline", ["0"])[0])
            zones = _score_all_zones(tl)
            incidents = db.list_incidents(100)
            counts = {"Critical": 0, "High": 0, "Moderate": 0, "Low": 0}
            road_counts = {"Blocked": 0, "Restricted": 0, "Open": 0}
            for z in zones:
                counts[z["risk_level"]] = counts.get(z["risk_level"], 0) + 1
                road_counts[z["road_status"]] = road_counts.get(z["road_status"], 0) + 1

            # 72h weather-linked average risk curve across all timelines
            forecast_curve = []
            for step in TIMELINE_STEPS:
                sz = _score_all_zones(step["id"])
                avg_s = round(sum(z["risk_score"] for z in sz) / len(sz), 1)
                avg_r = round(sum(z["rainfall_24h"] for z in sz) / len(sz), 1)
                high_c = sum(1 for z in sz if z["risk_score"] >= 58)
                forecast_curve.append({
                    "id": step["id"],
                    "label": step["label"],
                    "avg_risk": avg_s,
                    "avg_rain_24h": avg_r,
                    "high_risk_zones": high_c,
                    "note": step["note"],
                })

            # Emergency response prioritization score combines Risk, Population & Road Impact
            priority = []
            for z in zones:
                road_bonus = 18 if z["road_status"] == "Blocked" else (9 if z["road_status"] == "Restricted" else 0)
                pop_factor = min(20, z["population_at_risk"] / 3000.0)
                p_score = round(min(99, z["risk_score"] * 0.68 + road_bonus + pop_factor), 1)
                priority.append({
                    "id": z["id"],
                    "name": z["name"],
                    "state": z["state"],
                    "district": z["district"],
                    "highway": z["highway"],
                    "lat": z["lat"],
                    "lng": z["lng"],
                    "risk_score": z["risk_score"],
                    "risk_level": z["risk_level"],
                    "road_status": z["road_status"],
                    "population_at_risk": z["population_at_risk"],
                    "nearest_unit": z["nearest_unit"],
                    "priority_score": p_score,
                })
            priority.sort(key=lambda x: x["priority_score"], reverse=True)

            # State-level risk summary
            by_state = {}
            for z in zones:
                st = by_state.setdefault(z["state"], {"state": z["state"], "max_risk": 0, "zones": 0, "avg_risk": 0, "sum": 0})
                st["zones"] += 1
                st["sum"] += z["risk_score"]
                st["max_risk"] = max(st["max_risk"], z["risk_score"])
            state_summary = []
            for st in by_state.values():
                st["avg_risk"] = round(st["sum"] / st["zones"], 1)
                del st["sum"]
                state_summary.append(st)
            state_summary.sort(key=lambda x: x["max_risk"], reverse=True)

            return self._send_json({
                "timeline": tl,
                "total_zones": len(zones),
                "total_incidents": len(incidents),
                "severity_counts": counts,
                "road_counts": road_counts,
                "forecast_curve": forecast_curve,
                "priority_matrix": priority[:10],
                "road_corridors": [
                    {
                        "id": z["id"],
                        "highway": z["highway"],
                        "name": z["name"],
                        "state": z["state"],
                        "status": z["road_status"],
                        "risk_score": z["risk_score"],
                        "lat": z["lat"],
                        "lng": z["lng"],
                    }
                    for z in zones
                ],
                "state_summary": state_summary,
                "sensors": _live_sensors(),
                "data_feeds": DATA_FEEDS,
                "ml_metrics": ENGINE.metrics,
                "feature_importance": ENGINE.feature_importance,
            })

        return self.send_error(404, "Endpoint not found")

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json()
        except Exception as e:
            return self._send_json({"error": f"Invalid JSON payload: {e}"}, 400)

        if path == "/api/predict":
            pred = ENGINE.predict(
                slope_deg=body.get("slope_deg", 32),
                rainfall_4h=body.get("rainfall_4h", 50),
                rainfall_24h=body.get("rainfall_24h", 110),
                soil_moisture=body.get("soil_moisture", 75),
                ndvi=body.get("ndvi", 0.5),
                lithology_risk=body.get("lithology_risk", 0.72),
                road_cut_factor=body.get("road_cut_factor", 0.7),
                historical_events=body.get("historical_events", 10),
                elevation_m=body.get("elevation_m", 900),
                curvature=body.get("curvature", -0.2),
            )
            return self._send_json(pred)

        if path == "/api/route/analyze":
            start = body.get("start")
            end = body.get("end")
            tl = int(body.get("timeline", 0))
            if not start or not end:
                return self._send_json({"error": "Start and destination are required"}, 400)
            return self._send_json(_analyze_route(start, end, timeline=tl))

        if path == "/api/incidents":
            if "lat" not in body or "lng" not in body:
                return self._send_json({"error": "Coordinates required"}, 400)
            media_path = None
            media_type = None
            media_data = body.get("media_data")  # data URL
            if media_data and isinstance(media_data, str) and media_data.startswith("data:"):
                m = re.match(r"data:([^;]+);base64,(.+)", media_data, re.DOTALL)
                if m:
                    mime, b64 = m.group(1), m.group(2)
                    ext = mimetypes.guess_extension(mime) or (".mp4" if "video" in mime else ".jpg")
                    if ext == ".jpe":
                        ext = ".jpg"
                    if ext.lower() in ALLOWED_UPLOAD_EXT:
                        fname = f"{uuid.uuid4().hex}{ext.lower()}"
                        with open(os.path.join(UPLOAD_DIR, fname), "wb") as f:
                            f.write(base64.b64decode(b64))
                        media_path = f"/uploads/{fname}"
                        media_type = "video" if "video" in mime else "image"

            saved = db.add_incident({
                **body,
                "media_path": media_path,
                "media_type": media_type,
            })
            return self._send_json({"incident": saved}, 201)

        if path == "/api/incidents/sync":
            items = body.get("reports", [])
            synced = []
            for item in items:
                if "lat" in item and "lng" in item:
                    media_path = None
                    media_type = None
                    media_data = item.get("media_data")
                    if media_data and isinstance(media_data, str) and media_data.startswith("data:"):
                        m = re.match(r"data:([^;]+);base64,(.+)", media_data, re.DOTALL)
                        if m:
                            mime, b64 = m.group(1), m.group(2)
                            ext = mimetypes.guess_extension(mime) or ".jpg"
                            if ext == ".jpe":
                                ext = ".jpg"
                            if ext.lower() in ALLOWED_UPLOAD_EXT:
                                fname = f"{uuid.uuid4().hex}{ext.lower()}"
                                with open(os.path.join(UPLOAD_DIR, fname), "wb") as f:
                                    f.write(base64.b64decode(b64))
                                media_path = f"/uploads/{fname}"
                                media_type = "video" if "video" in mime else "image"
                    synced.append(db.add_incident({**item, "media_path": media_path, "media_type": media_type}))
            return self._send_json({"synced_count": len(synced), "incidents": synced})

        if path == "/api/demo/load":
            added = db.load_demo_incidents()
            return self._send_json({
                "added_incidents": added,
                "zones": _score_all_zones(int(body.get("timeline", 0))),
                "incidents": db.list_incidents(120),
            })

        if path == "/api/hotspots":
            if "lat" not in body or "lng" not in body:
                return self._send_json({"error": "Coordinates required"}, 400)
            return self._send_json({"hotspot": db.save_hotspot(body)}, 201)

        if path == "/api/alerts/dispatch":
            lang = body.get("language", "en")
            severity = body.get("severity", "HIGH").upper()
            location = body.get("location_name", "NER High-Risk Zone")
            highway = body.get("highway", "NH Corridor")
            score = float(body.get("risk_score", 78))
            msg = body.get("message") or SMS_TEMPLATES.get(lang, SMS_TEMPLATES["en"]).format(
                severity=severity, score=round(score, 1), location=location, highway=highway
            )
            channels = body.get("channels", "SMS, App Push, DDMA Sirens")
            recipients = int(body.get("recipients", random.randint(4200, 18500)))
            alert = db.add_alert({
                "title": body.get("title") or f"{highway} {severity} Landslide Alert",
                "location_name": location,
                "highway": highway,
                "severity": severity,
                "risk_score": score,
                "language": lang,
                "message": msg,
                "channels": channels,
                "recipients": recipients,
            })
            return self._send_json({"alert": alert, "status": "dispatched"}, 201)

        if path == "/api/chat":
            msg = body.get("message", "")
            ctx = body.get("context", {})
            tl = int(body.get("timeline", 0))
            reply = _generate_chat_reply(msg, ctx, timeline=tl)
            return self._send_json({"reply": reply, "model": "LANDguard3 Risk Advisor"})

        return self.send_error(404, "Endpoint not found")

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        m = re.match(r"^/api/hotspots/(\d+)$", parsed.path)
        if m:
            db.delete_hotspot(int(m.group(1)))
            return self._send_json({"deleted": int(m.group(1))})
        return self.send_error(404, "Endpoint not found")


def main():
    db.init_db()
    port = int(os.environ.get("PORT", "8080"))
    server = ThreadingHTTPServer(("0.0.0.0", port), LANDguard3Handler)
    print(f"LANDguard3 server running at http://localhost:{port}")
    print(f"ML Engine: {ENGINE.metrics['model_type']} | Accuracy: {ENGINE.metrics['accuracy']}% | F1: {ENGINE.metrics['f1_score']}%")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down LANDguard3 server.")
        server.server_close()


if __name__ == "__main__":
    main()
