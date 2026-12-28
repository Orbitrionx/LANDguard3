# -*- coding: utf-8 -*-
"""
SQLite persistence layer for incidents (with geo-tagged media), bookmarked hotspots,
automated early warning alert logs, and weather cache.
"""

import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone

from ner_data import DEMO_EXTRA_INCIDENTS, SEED_INCIDENTS

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "landguard3.db")


def get_conn():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    return conn


def _iso_now(offset_minutes=0):
    return (datetime.now(timezone.utc) + timedelta(minutes=offset_minutes)).isoformat()


def init_db():
    conn = get_conn()
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS incidents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id TEXT UNIQUE,
            category TEXT NOT NULL,
            severity TEXT NOT NULL,
            lat REAL NOT NULL,
            lng REAL NOT NULL,
            location_name TEXT,
            reporter TEXT,
            description TEXT,
            media_path TEXT,
            media_type TEXT,
            source TEXT DEFAULT 'community',
            status TEXT DEFAULT 'Pending',
            risk_score REAL DEFAULT 55.0,
            created_at TEXT NOT NULL
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS hotspots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT UNIQUE,
            name TEXT NOT NULL,
            lat REAL NOT NULL,
            lng REAL NOT NULL,
            state TEXT,
            risk_score REAL,
            risk_level TEXT,
            created_at TEXT NOT NULL
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            location_name TEXT,
            highway TEXT,
            severity TEXT NOT NULL,
            risk_score REAL,
            language TEXT NOT NULL,
            message TEXT NOT NULL,
            channels TEXT NOT NULL,
            recipients INTEGER DEFAULT 0,
            created_at TEXT NOT NULL
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS weather_cache (
            cache_key TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)

    # Seed initial realistic NER community reports if empty
    count = cur.execute("SELECT COUNT(*) FROM incidents").fetchone()[0]
    if count == 0:
        for idx, item in enumerate(SEED_INCIDENTS):
            score = 84.0 if item["severity"] == "High" else (61.0 if item["severity"] == "Medium" else 34.0)
            cur.execute("""
                INSERT INTO incidents (client_id, category, severity, lat, lng, location_name, reporter, description, source, status, risk_score, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                f"seed-{idx+1}",
                item["category"],
                item["severity"],
                item["lat"],
                item["lng"],
                item["location_name"],
                item["reporter"],
                item["description"],
                item["source"],
                item["status"],
                score,
                _iso_now(-25 * (idx + 1)),
            ))

    # Seed initial automated alert log if empty
    acount = cur.execute("SELECT COUNT(*) FROM alerts").fetchone()[0]
    if acount == 0:
        cur.execute("""
            INSERT INTO alerts (title, location_name, highway, severity, risk_score, language, message, channels, recipients, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            "NH-6 Sonapur Critical Landslide Warning",
            "Sonapur Tunnel–Umkiang (NH-6)",
            "NH-6",
            "CRITICAL",
            86.4,
            "en",
            "🚨 LANDguard3 CRITICAL ALERT: High landslide risk (86.4/100) near Sonapur Tunnel–Umkiang. Avoid non-essential travel on NH-6. Heavy rainfall & saturated soil detected. Helpline: 1070 / 112.",
            "SMS, App Push, DDMA Sirens",
            14280,
            _iso_now(-38),
        ))
        cur.execute("""
            INSERT INTO alerts (title, location_name, highway, severity, risk_score, language, message, channels, recipients, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            "NH-29 Paglapahar Boulder Fall Advisory",
            "Kohima–Dimapur Paglapahar (NH-29)",
            "NH-29",
            "HIGH",
            81.2,
            "hi",
            "🚨 LANDguard3 HIGH चेतावनी: कोहिमा-दीमापुर पगलापहाड़ के पास भूस्खलन का उच्च जोखिम (81.2/100)। NH-29 पर अनावश्यक यात्रा से बचें। हेल्पलाइन: 1070 / 112।",
            "SMS, App Push",
            9650,
            _iso_now(-92),
        ))

    conn.commit()
    conn.close()


def list_incidents(limit=100):
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM incidents ORDER BY created_at DESC LIMIT ?", (limit,)
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_incident(data):
    conn = get_conn()
    cur = conn.cursor()
    client_id = data.get("client_id")
    if client_id:
        existing = cur.execute("SELECT * FROM incidents WHERE client_id = ?", (client_id,)).fetchone()
        if existing:
            conn.close()
            return dict(existing)

    sev = data.get("severity", "Medium")
    default_score = 84.0 if sev == "High" else (62.0 if sev == "Medium" else 35.0)
    cur.execute("""
        INSERT INTO incidents (client_id, category, severity, lat, lng, location_name, reporter, description, media_path, media_type, source, status, risk_score, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        client_id,
        data.get("category", "Landslide"),
        sev,
        float(data["lat"]),
        float(data["lng"]),
        data.get("location_name") or f"Custom Pin ({float(data['lat']):.3f}, {float(data['lng']):.3f})",
        data.get("reporter") or "Anonymous Reporter",
        data.get("description") or "Hazard observation submitted from field.",
        data.get("media_path"),
        data.get("media_type"),
        data.get("source", "community"),
        data.get("status", "Pending"),
        float(data.get("risk_score") or default_score),
        data.get("created_at") or _iso_now(),
    ))
    new_id = cur.lastrowid
    row = cur.execute("SELECT * FROM incidents WHERE id = ?", (new_id,)).fetchone()
    conn.commit()
    conn.close()
    return dict(row)


def load_demo_incidents():
    added = 0
    for idx, item in enumerate(DEMO_EXTRA_INCIDENTS):
        cid = f"demo-extra-{idx+1}"
        conn = get_conn()
        exists = conn.execute("SELECT 1 FROM incidents WHERE client_id = ?", (cid,)).fetchone()
        conn.close()
        if not exists:
            add_incident({**item, "client_id": cid, "created_at": _iso_now(-10 * (idx + 1))})
            added += 1
    return added


def list_hotspots():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM hotspots ORDER BY created_at DESC").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def save_hotspot(data):
    conn = get_conn()
    cur = conn.cursor()
    key = f"{float(data['lat']):.4f},{float(data['lng']):.4f}"
    cur.execute("""
        INSERT INTO hotspots (key, name, lat, lng, state, risk_score, risk_level, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
            name=excluded.name,
            risk_score=excluded.risk_score,
            risk_level=excluded.risk_level
    """, (
        key,
        data.get("name", "Monitored Slope"),
        float(data["lat"]),
        float(data["lng"]),
        data.get("state", "NER"),
        float(data.get("risk_score", 0)),
        data.get("risk_level", "Moderate"),
        _iso_now(),
    ))
    row = cur.execute("SELECT * FROM hotspots WHERE key = ?", (key,)).fetchone()
    conn.commit()
    conn.close()
    return dict(row)


def delete_hotspot(hotspot_id):
    conn = get_conn()
    conn.execute("DELETE FROM hotspots WHERE id = ?", (int(hotspot_id),))
    conn.commit()
    conn.close()


def list_alerts(limit=50):
    conn = get_conn()
    rows = conn.execute("SELECT * FROM alerts ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_alert(data):
    conn = get_conn()
    cur = conn.cursor()
    cur.execute("""
        INSERT INTO alerts (title, location_name, highway, severity, risk_score, language, message, channels, recipients, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        data.get("title", "Landslide Early Warning"),
        data.get("location_name", "NER Zone"),
        data.get("highway", "Regional Corridor"),
        data.get("severity", "HIGH"),
        float(data.get("risk_score", 70)),
        data.get("language", "en"),
        data.get("message", ""),
        data.get("channels", "SMS, App Push"),
        int(data.get("recipients", 2500)),
        _iso_now(),
    ))
    new_id = cur.lastrowid
    row = cur.execute("SELECT * FROM alerts WHERE id = ?", (new_id,)).fetchone()
    conn.commit()
    conn.close()
    return dict(row)


def get_cache(key, max_age_seconds=1800):
    conn = get_conn()
    row = conn.execute("SELECT payload, updated_at FROM weather_cache WHERE cache_key = ?", (key,)).fetchone()
    conn.close()
    if not row:
        return None
    try:
        updated = datetime.fromisoformat(row["updated_at"])
        if (datetime.now(timezone.utc) - updated).total_seconds() > max_age_seconds:
            return None
        return json.loads(row["payload"])
    except Exception:
        return None


def set_cache(key, payload):
    conn = get_conn()
    conn.execute("""
        INSERT INTO weather_cache (cache_key, payload, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at
    """, (key, json.dumps(payload), _iso_now()))
    conn.commit()
    conn.close()
