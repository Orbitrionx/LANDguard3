/* LANDguard3 — AI-Based Early Warning & Landslide Risk Monitoring System (PS 26001) */
(() => {
  const STATE = {
    lang: "en",
    timeline: 0,
    basemap: "satellite",
    heatmapOn: true,
    simulatedOffline: false,
    config: null,
    zones: [],
    incidents: [],
    hotspots: [],
    alertsHistory: [],
    activeDrawer: null,
    selectedInspect: null,
    routeStart: null,
    routeEnd: null,
    activeRoute: null,
    reportCoords: null,
    reportCategory: "Landslide",
    reportSeverity: "Medium",
    reportMediaData: null,
    reportMediaType: null,
    spinActive: true,
    charts: {},
    sensorTimer: null,
  };

  let map = null;
  let zoneMarkers = [];
  let incidentMarkers = [];
  let customPinMarker = null;
  let reportPinMarker = null;
  let routePointMarkers = [];

  const t = (key) => (window.I18N[STATE.lang] && window.I18N[STATE.lang][key]) || window.I18N.en[key] || key;
  const isOffline = () => STATE.simulatedOffline || !navigator.onLine;

  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function toast(msg, type = "ok") {
    const c = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type === "warn" ? "warn" : type === "err" ? "err" : ""}`;
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function refreshIcons() {
    if (window.lucide) window.lucide.createIcons();
  }

  function riskClass(score) {
    if (score >= 75) return "critical";
    if (score >= 58) return "high";
    if (score >= 36) return "moderate";
    return "low";
  }

  function riskColor(score) {
    if (score >= 75) return "#ef4444";
    if (score >= 58) return "#f97316";
    if (score >= 36) return "#f59e0b";
    return "#10b981";
  }

  function timeAgo(iso) {
    if (!iso) return "just now";
    const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (sec < 60) return "just now";
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
    return `${Math.floor(sec / 86400)}d ago`;
  }

  /* ======================== STARFIELD ======================== */
  function initStarfield() {
    const canvas = document.getElementById("starfield");
    const ctx = canvas.getContext("2d");
    let stars = [];
    function resize() {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      stars = Array.from({ length: 420 }, () => ({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        r: Math.random() < 0.85 ? (Math.random() * 0.95 + 0.25) : (Math.random() * 1.45 + 0.8),
        a: Math.random() * 0.72 + 0.18,
        tw: Math.random() * 0.014 + 0.003,
      }));
    }
    resize();
    window.addEventListener("resize", resize);
    function draw(ts) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      for (const s of stars) {
        const alpha = s.a * (0.74 + 0.26 * Math.sin(ts * s.tw + s.x));
        ctx.fillStyle = `rgba(235, 243, 255, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  }

  /* ======================== OFFLINE QUEUE ======================== */
  const QUEUE_KEY = "landguard3_offline_queue";
  function getQueue() {
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); } catch { return []; }
  }
  function setQueue(arr) {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(arr));
    updateNetworkUI();
  }

  function updateNetworkUI() {
    const off = isOffline();
    const qLen = getQueue().length;
    const dot = document.getElementById("net-dot");
    const lbl = document.getElementById("net-label");
    const syncBtn = document.getElementById("sync-now-btn");
    const qBadge = document.getElementById("offline-queue-badge");
    const offBtn = document.getElementById("toggle-offline-btn");
    const offIcon = document.getElementById("offline-icon");

    dot.classList.toggle("offline", off);
    offBtn.classList.toggle("active-offline", STATE.simulatedOffline);
    offIcon.setAttribute("data-lucide", off ? "wifi-off" : "wifi");
    if (off) {
      lbl.textContent = `Offline Mode · ${qLen} queued`;
    } else {
      lbl.textContent = qLen > 0 ? `Online · ${qLen} ready to sync` : `PS 26001 · Live RF-ML`;
    }
    syncBtn.style.display = !off && qLen > 0 ? "inline-flex" : "none";
    qBadge.style.display = qLen > 0 ? "flex" : "none";
    qBadge.textContent = String(qLen);
    refreshIcons();
  }

  async function syncOfflineQueue() {
    const q = getQueue();
    if (!q.length || isOffline()) return;
    try {
      const resp = await fetch("/api/incidents/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reports: q }),
      });
      if (!resp.ok) throw new Error("Sync failed");
      const data = await resp.json();
      setQueue([]);
      toast(`Synced ${data.synced_count} offline report(s) to cloud DB`);
      await loadIncidents();
    } catch {
      toast("Unable to sync queued reports right now", "warn");
    }
  }

  /* ======================== 3D GOOGLE-EARTH GLOBE ======================== */
  function buildMapStyle() {
    return {
      version: 8,
      name: "LANDguard3 Google Earth Globe",
      projection: { type: "globe" },
      sources: {
        satellite: {
          type: "raster",
          tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
          tileSize: 256,
          attribution: "© Esri, Maxar, Earthstar Geographics",
        },
        dark: {
          type: "raster",
          tiles: ["https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png"],
          tileSize: 256,
          attribution: "© CARTO © OpenStreetMap",
        },
        boundaries: {
          type: "raster",
          tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"],
          tileSize: 256,
        },
        "terrain-dem": {
          type: "raster-dem",
          tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
          encoding: "terrarium",
          tileSize: 256,
          maxzoom: 14,
        },
      },
      layers: [
        {
          id: "bg-space",
          type: "background",
          paint: { "background-color": "rgba(0,0,0,0)" },
        },
        {
          id: "layer-dark",
          type: "raster",
          source: "dark",
          layout: { visibility: "none" },
          paint: { "raster-opacity": 1 },
        },
        {
          id: "layer-satellite",
          type: "raster",
          source: "satellite",
          layout: { visibility: "visible" },
          paint: { "raster-saturation": 0.2, "raster-contrast": 0.1, "raster-brightness-min": 0.01 },
        },
        {
          id: "layer-hillshade",
          type: "hillshade",
          source: "terrain-dem",
          layout: { visibility: "visible" },
          paint: {
            "hillshade-exaggeration": 0.45,
            "hillshade-shadow-color": "#020612",
            "hillshade-highlight-color": "#ffffff",
          },
        },
        {
          id: "layer-boundaries",
          type: "raster",
          source: "boundaries",
          layout: { visibility: "visible" },
          paint: {
            "raster-opacity": ["interpolate", ["linear"], ["zoom"], 3.8, 0, 5.4, 0.82],
          },
        },
      ],
      sky: {
        "sky-color": "transparent",
        "horizon-color": "transparent",
        "fog-color": "transparent",
        "sky-horizon-blend": 0.5,
        "horizon-fog-blend": 0.5,
        "fog-ground-blend": 1.0,
        "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5.5, 0.94, 8.5, 0],
      },
    };
  }

  function updateGlobeHud(lat = null, lng = null) {
    if (!map) return;
    const c = map.getCenter();
    const la = lat ?? c.lat;
    const ln = lng ?? c.lng;
    const z = map.getZoom();
    const mapEl = document.getElementById("map");
    if (mapEl) mapEl.classList.toggle("globe-far", z < 4.1);
    const altKm = Math.max(0.4, Math.round(42000 / Math.pow(2, z)));
    const altText = altKm >= 100 ? `Alt ~${altKm.toLocaleString()} km` : `Alt ~${altKm} km`;
    const ns = la >= 0 ? "N" : "S";
    const ew = ln >= 0 ? "E" : "W";
    const el = document.getElementById("hud-coords");
    if (el) el.textContent = `${Math.abs(la).toFixed(2)}°${ns}, ${Math.abs(ln).toFixed(2)}°${ew} · ${altText}`;

    const is3d = map.getPitch() > 15;
    const tiltBtn = document.getElementById("hud-tilt-btn");
    const tiltLbl = document.getElementById("hud-tilt-label");
    if (tiltBtn && tiltLbl) {
      tiltBtn.classList.toggle("active", is3d);
      tiltLbl.textContent = is3d ? "3D" : "2D";
    }
    const spinBtn = document.getElementById("hud-spin-btn");
    if (spinBtn) spinBtn.classList.toggle("active", STATE.spinActive);
  }

  function startGlobeSpinLoop() {
    let lastTs = 0;
    function step(ts) {
      if (map && STATE.spinActive && map.getZoom() < 3.5 && !isOffline()) {
        if (lastTs) {
          const dt = Math.min(0.1, (ts - lastTs) / 1000);
          const c = map.getCenter();
          map.setCenter([c.lng + dt * 2.2, c.lat]);
        }
        lastTs = ts;
      } else {
        lastTs = 0;
      }
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function initMap() {
    map = new maplibregl.Map({
      container: "map",
      style: buildMapStyle(),
      center: [76.0, 22.0],
      zoom: 2.38,
      pitch: 24,
      bearing: 0,
      antialias: true,
      dragRotate: true,
      pitchWithRotate: true,
      maxPitch: 75,
      maxZoom: 16,
      minZoom: 1.2,
    });

    map.on("load", () => {
      try {
        map.setLight({ anchor: "viewport", color: "#ffffff", intensity: 0.42, position: [1.3, 180, 45] });
      } catch {}
      try {
        map.setTerrain({ source: "terrain-dem", exaggeration: 1.65 });
      } catch {}

      // Risk Heatmap GeoJSON source & layer (fades in smoothly as you zoom in toward NER)
      map.addSource("risk-heat", {
        type: "geojson",
        data: buildHeatGeoJSON(),
      });
      map.addLayer({
        id: "risk-heat-layer",
        type: "heatmap",
        source: "risk-heat",
        layout: { visibility: STATE.heatmapOn ? "visible" : "none" },
        paint: {
          "heatmap-weight": ["interpolate", ["linear"], ["get", "risk_score"], 20, 0.15, 65, 0.65, 95, 1],
          "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 3.8, 0.4, 7, 1.35, 11, 1.7],
          "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 4, 22, 7, 40, 10, 54],
          "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], 3.7, 0, 4.8, 0.72, 10, 0.42, 13, 0.25],
          "heatmap-color": [
            "interpolate", ["linear"], ["heatmap-density"],
            0, "rgba(0,0,0,0)",
            0.22, "rgba(16,185,129,0.52)",
            0.5, "rgba(245,158,11,0.72)",
            0.78, "rgba(249,115,22,0.85)",
            1, "rgba(239,68,68,0.95)",
          ],
        },
      });

      // Safe Route Planner glowing layers
      map.addSource("route-segments", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-glow",
        type: "line",
        source: "route-segments",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 5, 10, 12, 16],
          "line-blur": 6,
          "line-opacity": 0.45,
        },
      });
      map.addLayer({
        id: "route-core",
        type: "line",
        source: "route-segments",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 5, 3.2, 12, 5],
          "line-opacity": 0.98,
        },
      });

      renderZoneMarkers();
      renderIncidentMarkers();
      updateGlobeHud();
      startGlobeSpinLoop();
    });

    map.on("mousemove", (e) => updateGlobeHud(e.lngLat.lat, e.lngLat.lng));
    map.on("move", () => updateGlobeHud());

    // Click anywhere on the globe to inspect terrain OR pick incident coords!
    map.on("click", (e) => {
      STATE.spinActive = false;
      updateGlobeHud();
      const { lng, lat } = e.lngLat;

      if (STATE.activeDrawer === "report") {
        STATE.reportCoords = { lat, lng };
        placeReportPin(lat, lng);
        const coordEl = document.getElementById("report-coords-display");
        if (coordEl) {
          coordEl.textContent = `Pinned: ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
          coordEl.style.color = "#6ee7b7";
        }
        return;
      }

      inspectLocation(lat, lng, null, true);
    });

    // Stop auto-spin on user drag/wheel
    map.on("mousedown", () => { STATE.spinActive = false; updateGlobeHud(); });
    map.on("wheel", () => { STATE.spinActive = false; updateGlobeHud(); });
  }

  function buildHeatGeoJSON() {
    const features = [];
    for (const z of STATE.zones) {
      features.push({
        type: "Feature",
        properties: { risk_score: z.risk_score },
        geometry: { type: "Point", coordinates: [z.lng, z.lat] },
      });
    }
    for (const inc of STATE.incidents) {
      features.push({
        type: "Feature",
        properties: { risk_score: inc.risk_score || 60 },
        geometry: { type: "Point", coordinates: [inc.lng, inc.lat] },
      });
    }
    return { type: "FeatureCollection", features };
  }

  function updateHeatmapData() {
    const src = map && map.getSource("risk-heat");
    if (src) src.setData(buildHeatGeoJSON());
  }

  function renderZoneMarkers() {
    zoneMarkers.forEach((m) => m.remove());
    zoneMarkers = [];
    if (!map) return;

    for (const z of STATE.zones) {
      const el = document.createElement("div");
      const cls = riskClass(z.risk_score);
      el.className = `zone-marker ${cls}`;
      el.setAttribute("data-label", `${z.highway} · ${Math.round(z.risk_score)}`);
      el.title = `${z.name} (${z.risk_score}/100)`;
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        STATE.spinActive = false;
        map.flyTo({ center: [z.lng, z.lat], zoom: Math.max(map.getZoom(), 9.2), pitch: 42, duration: 1350 });
        showInspectData(z);
      });
      const marker = new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([z.lng, z.lat]).addTo(map);
      zoneMarkers.push(marker);
    }
    updateHeatmapData();
  }

  function renderIncidentMarkers() {
    incidentMarkers.forEach((m) => m.remove());
    incidentMarkers = [];
    if (!map) return;

    for (const inc of STATE.incidents) {
      const el = document.createElement("div");
      el.className = "incident-marker";
      el.style.background =
        inc.severity === "High" ? "#ef4444" : inc.severity === "Medium" ? "#f59e0b" : "#38bdf8";
      el.title = `${inc.category}: ${inc.location_name}`;
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        STATE.spinActive = false;
        map.flyTo({ center: [inc.lng, inc.lat], zoom: 11.2, pitch: 45, duration: 1200 });
        inspectLocation(inc.lat, inc.lng, inc.location_name, false);
      });
      const m = new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([inc.lng, inc.lat]).addTo(map);
      incidentMarkers.push(m);
    }
    updateHeatmapData();
  }

  function placeCustomPin(lat, lng) {
    if (customPinMarker) customPinMarker.remove();
    const el = document.createElement("div");
    el.className = "custom-pin-marker";
    customPinMarker = new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([lng, lat]).addTo(map);
  }

  function placeReportPin(lat, lng) {
    if (reportPinMarker) reportPinMarker.remove();
    const el = document.createElement("div");
    el.className = "custom-pin-marker";
    el.style.background = "#f59e0b";
    el.style.boxShadow = "0 0 18px rgba(245,158,11,0.95)";
    reportPinMarker = new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([lng, lat]).addTo(map);
  }

  function setBasemap(mode) {
    STATE.basemap = mode;
    document.querySelectorAll("[data-basemap]").forEach((b) => b.classList.toggle("active", b.dataset.basemap === mode));
    if (!map) return;
    map.setLayoutProperty("layer-satellite", "visibility", mode === "satellite" ? "visible" : "none");
    map.setLayoutProperty("layer-boundaries", "visibility", mode === "satellite" ? "visible" : "none");
    map.setLayoutProperty("layer-dark", "visibility", mode === "dark" ? "visible" : "none");
  }

  /* ======================== DATA FETCHING ======================== */
  async function loadConfig() {
    try {
      const resp = await fetch("/api/config");
      STATE.config = await resp.json();
      localStorage.setItem("landguard3_config", JSON.stringify(STATE.config));
    } catch {
      const cached = localStorage.getItem("landguard3_config");
      if (cached) STATE.config = JSON.parse(cached);
    }
  }

  async function loadZones() {
    try {
      if (isOffline()) throw new Error("offline");
      const resp = await fetch(`/api/zones?timeline=${STATE.timeline}`);
      const data = await resp.json();
      STATE.zones = data.zones || [];
      localStorage.setItem(`landguard3_zones_${STATE.timeline}`, JSON.stringify(STATE.zones));
    } catch {
      const cached = localStorage.getItem(`landguard3_zones_${STATE.timeline}`) || localStorage.getItem("landguard3_zones_0");
      if (cached) STATE.zones = JSON.parse(cached);
    }
    renderZoneMarkers();
    if (STATE.activeDrawer === "pins") renderDrawer("pins");
  }

  async function loadIncidents() {
    try {
      if (isOffline()) throw new Error("offline");
      const resp = await fetch("/api/incidents");
      const data = await resp.json();
      STATE.incidents = data.incidents || [];
      localStorage.setItem("landguard3_incidents", JSON.stringify(STATE.incidents));
    } catch {
      const cached = localStorage.getItem("landguard3_incidents");
      if (cached) STATE.incidents = JSON.parse(cached);
    }
    // Include queued offline reports visually too
    const queued = getQueue().map((q, i) => ({ ...q, id: `offline-${i}`, status: "Queued Offline", created_at: q.created_at || new Date().toISOString() }));
    const badge = document.getElementById("alerts-count-badge");
    badge.textContent = String(STATE.incidents.length + queued.length);
    renderIncidentMarkers();
    renderAlertsFeed();
  }

  async function loadHotspots() {
    try {
      if (isOffline()) throw new Error("offline");
      const resp = await fetch("/api/hotspots");
      const data = await resp.json();
      STATE.hotspots = data.hotspots || [];
      localStorage.setItem("landguard3_hotspots", JSON.stringify(STATE.hotspots));
    } catch {
      const cached = localStorage.getItem("landguard3_hotspots");
      if (cached) STATE.hotspots = JSON.parse(cached);
    }
    if (STATE.activeDrawer === "hotspots") renderDrawer("hotspots");
    syncHotspotButtonState();
  }

  /* ======================== TERRAIN INSPECTOR ======================== */
  async function inspectLocation(lat, lng, customName = null, fly = false) {
    placeCustomPin(lat, lng);
    if (fly && map) {
      map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 9.4), pitch: 38, duration: 1100 });
    }
    const loader = document.getElementById("telemetry-loader");
    loader.classList.add("active");
    try {
      if (isOffline()) throw new Error("offline");
      const q = new URLSearchParams({ lat: String(lat), lng: String(lng), timeline: String(STATE.timeline) });
      if (customName) q.set("name", customName);
      const resp = await fetch(`/api/inspect?${q}`);
      const data = await resp.json();
      showInspectData(data);
    } catch {
      // Offline fallback from nearest cached NER zone
      let nearest = STATE.zones[0] || { name: "Offline Slope Node", risk_score: 62, risk_level: "High", slope_deg: 34, rainfall_4h: 58, rainfall_24h: 120, soil_moisture: 80, elevation_m: 900, ndvi: 0.5, factor_of_safety: 1.09, ai_suggestion: "Offline mode active. Exercise caution on steep hill-cut slopes during rainfall.", contributions: [] };
      let bestD = 1e9;
      for (const z of STATE.zones) {
        const d = Math.hypot(z.lat - lat, z.lng - lng);
        if (d < bestD) { bestD = d; nearest = z; }
      }
      showInspectData({
        ...nearest,
        name: customName || nearest.name,
        lat: Number(lat.toFixed(5)),
        lng: Number(lng.toFixed(5)),
        data_source: "Offline Cache",
      });
    } finally {
      loader.classList.remove("active");
    }
  }

  function showInspectData(d) {
    STATE.selectedInspect = d;
    document.getElementById("inspect-card").classList.add("open");
    document.getElementById("insp-name").textContent = d.name || "Terrain Inspection";
    document.getElementById("insp-coords").textContent = `${Number(d.lat).toFixed(4)}, ${Number(d.lng).toFixed(4)} · ${d.state || "NER"}`;

    const cls = riskClass(d.risk_score);
    const pill = document.getElementById("insp-risk-pill");
    pill.className = `risk-pill risk-${cls}`;
    pill.textContent = `Risk: ${d.risk_score}/100`;

    document.getElementById("insp-fs-pill").textContent = `FS: ${d.factor_of_safety ?? "1.12"}`;
    document.getElementById("insp-src-pill").textContent = d.data_source || "RF ML";

    document.getElementById("insp-slope").textContent = `${d.slope_deg}°`;
    document.getElementById("bar-slope").style.width = `${Math.min(100, (d.slope_deg / 52) * 100)}%`;

    document.getElementById("insp-rain").textContent = `${d.rainfall_4h} mm`;
    document.getElementById("bar-rain").style.width = `${Math.min(100, (d.rainfall_4h / 120) * 100)}%`;

    document.getElementById("insp-moist").textContent = `${d.soil_moisture}%`;
    document.getElementById("bar-moist").style.width = `${Math.min(100, d.soil_moisture)}%`;
    document.getElementById("bar-moist").style.background = d.soil_moisture >= 84 ? "#ef4444" : d.soil_moisture >= 70 ? "#f59e0b" : "#10b981";

    document.getElementById("insp-elev").textContent = `${d.elevation_m || 850} m · ${d.ndvi ?? 0.5}`;

    const drivers = document.getElementById("insp-drivers");
    drivers.innerHTML = (d.contributions || [])
      .slice(0, 4)
      .map((c) => `<span class="driver-chip">${esc(c.feature)}: +${c.impact}</span>`)
      .join("");

    document.getElementById("insp-advice").textContent = d.ai_suggestion || d.recommended_action || "";

    // Update AI Chat context bar too
    document.getElementById("chat-ctx-name").textContent = (d.name || "Selected Zone").slice(0, 32);
    document.getElementById("chat-ctx-score").textContent = `${d.risk_score}/100 · ${d.risk_level}`;

    syncHotspotButtonState();
    refreshIcons();
  }

  function syncHotspotButtonState() {
    const btn = document.getElementById("insp-hotspot-btn");
    if (!btn || !STATE.selectedInspect) return;
    const saved = STATE.hotspots.some(
      (h) => Math.abs(h.lat - STATE.selectedInspect.lat) < 0.01 && Math.abs(h.lng - STATE.selectedInspect.lng) < 0.01
    );
    btn.querySelector("span").textContent = saved ? t("btn_saved") : t("btn_hotspot");
    btn.style.borderColor = saved ? "rgba(52,211,153,0.6)" : "";
    btn.style.color = saved ? "#6ee7b7" : "";
  }

  /* ======================== LEFT DRAWER PANELS ======================== */
  function openDrawer(kind) {
    if (STATE.activeDrawer === kind) {
      closeDrawer();
      return;
    }
    STATE.activeDrawer = kind;
    document.querySelectorAll("[data-drawer]").forEach((b) => b.classList.toggle("active", b.dataset.drawer === kind));
    document.getElementById("left-drawer").classList.add("open");
    document.getElementById("status-pill").classList.add("hidden-under-drawer");
    renderDrawer(kind);
  }

  function closeDrawer() {
    STATE.activeDrawer = null;
    document.querySelectorAll("[data-drawer]").forEach((b) => b.classList.remove("active"));
    document.getElementById("left-drawer").classList.remove("open");
    document.getElementById("status-pill").classList.remove("hidden-under-drawer");
  }

  function renderDrawer(kind) {
    const titleEl = document.getElementById("drawer-title");
    const body = document.getElementById("drawer-body");

    if (kind === "locate") {
      titleEl.innerHTML = `<i data-lucide="crosshair"></i><span>${esc(t("nav_locate"))}</span>`;
      body.innerHTML = `
        <p style="font-size:12px;line-height:1.5;color:var(--text-secondary);">${esc(t("locate_desc"))}</p>
        <button class="btn btn-primary btn-block" id="do-locate-btn">
          <i data-lucide="navigation" style="width:14px;height:14px;"></i>
          <span>${esc(t("locate_btn"))}</span>
        </button>
        <div style="border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;">
          <label class="field-label">Quick Fly — NER State Hubs</label>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${[
              ["Guwahati–Shillong (Assam/Meghalaya)", 25.9022, 91.8781],
              ["Gangtok–Mangan (Sikkim)", 27.5097, 88.5322],
              ["Kohima–Dimapur (Nagaland)", 25.754, 93.9612],
              ["Imphal–Noney (Manipur)", 24.835, 93.6215],
              ["Aizawl–Hunthar (Mizoram)", 23.758, 92.7195],
              ["Itanagar–Karsingsa (Arunachal)", 27.1025, 93.7485],
              ["Atharamura (Tripura)", 23.829, 91.771],
            ].map(([n, la, ln]) => `<button class="pin-card" style="text-align:left;" data-fly="${la},${ln},${esc(n)}"><div class="pin-card-title">${esc(n)}</div><div class="pin-card-sub" style="margin:0;">${la.toFixed(3)}, ${ln.toFixed(3)}</div></button>`).join("")}
          </div>
        </div>
      `;
      body.querySelector("#do-locate-btn").onclick = () => {
        if (!navigator.geolocation) {
          toast("GPS unavailable — flying to Guwahati HQ", "warn");
          inspectLocation(26.1445, 91.7362, "Guwahati HQ (NER)", true);
          return;
        }
        toast("Requesting device GPS location...");
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            inspectLocation(pos.coords.latitude, pos.coords.longitude, "My GPS Location", true);
          },
          () => {
            toast("GPS blocked — centering on Guwahati–Shillong corridor", "warn");
            inspectLocation(25.9022, 91.8781, "Guwahati–Shillong Corridor", true);
          },
          { timeout: 6000 }
        );
      };
      body.querySelectorAll("[data-fly]").forEach((btn) => {
        btn.onclick = () => {
          const [la, ln, nm] = btn.dataset.fly.split(",");
          inspectLocation(Number(la), Number(ln), nm, true);
        };
      });
    } else if (kind === "pins") {
      titleEl.innerHTML = `<i data-lucide="map-pin"></i><span>${esc(t("nav_pins"))}</span>`;
      const sorted = [...STATE.zones].sort((a, b) => b.risk_score - a.risk_score);
      body.innerHTML = `
        <div class="input-wrap">
          <input class="input" id="pins-search" placeholder="${esc(t("search_ph"))}" autocomplete="off" />
          <div class="autocomplete-list" id="pins-ac"></div>
        </div>
        <label class="field-label" style="margin-top:4px;">Active Monitored NER Zones (${sorted.length})</label>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${sorted.map((z) => `
            <div class="pin-card" data-zone-id="${esc(z.id)}">
              <div class="pin-card-head">
                <span class="pin-card-title">${esc(z.name)}</span>
                <span class="risk-pill risk-${riskClass(z.risk_score)}" style="font-size:10px;padding:2px 6px;">${z.risk_score}</span>
              </div>
              <div class="pin-card-sub">${esc(z.state)} · ${esc(z.highway)} · Road: <strong>${esc(z.road_status)}</strong></div>
              <div class="metric-bar"><div class="metric-fill" style="width:${z.risk_score}%;background:${riskColor(z.risk_score)};"></div></div>
            </div>
          `).join("")}
        </div>
      `;
      wireAutocomplete("pins-search", "pins-ac", (item) => {
        inspectLocation(item.lat, item.lng, item.name, true);
      });
      body.querySelectorAll("[data-zone-id]").forEach((el) => {
        el.onclick = () => {
          const z = STATE.zones.find((x) => x.id === el.dataset.zoneId);
          if (z) {
            map.flyTo({ center: [z.lng, z.lat], zoom: 9.8, pitch: 44, duration: 1200 });
            showInspectData(z);
          }
        };
      });
    } else if (kind === "route") {
      titleEl.innerHTML = `<i data-lucide="route"></i><span>${esc(t("nav_route"))}</span>`;
      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <label class="field-label" style="margin:0;">Start Location</label>
          <button class="bubble-mini-btn" id="use-current-btn" style="color:var(--accent-emerald-bright);">${esc(t("use_current"))}</button>
        </div>
        <div class="input-wrap">
          <input class="input" id="route-start-input" value="${esc(STATE.routeStart?.name || "")}" placeholder="${esc(t("origin_ph"))}" autocomplete="off" />
          <div class="autocomplete-list" id="route-start-ac"></div>
        </div>

        <label class="field-label">Destination Location</label>
        <div class="input-wrap">
          <input class="input" id="route-end-input" value="${esc(STATE.routeEnd?.name || "")}" placeholder="${esc(t("dest_ph"))}" autocomplete="off" />
          <div class="autocomplete-list" id="route-end-ac"></div>
        </div>

        <button class="btn btn-primary btn-block" id="check-route-btn">
          <i data-lucide="scan-line" style="width:14px;height:14px;"></i>
          <span>${esc(t("check_route"))}</span>
        </button>

        <div style="display:flex;flex-wrap:wrap;gap:5px;">
          <button class="quick-chip" data-preset="ghy-shl">Guwahati → Shillong</button>
          <button class="quick-chip" data-preset="dim-koh">Dimapur → Kohima</button>
          <button class="quick-chip" data-preset="gtok-mng">Gangtok → Mangan</button>
          <button class="quick-chip" data-preset="shl-slc">Shillong → Silchar</button>
        </div>

        <div id="route-result-box">${renderRouteResultHTML()}</div>
      `;

      wireAutocomplete("route-start-input", "route-start-ac", (it) => { STATE.routeStart = it; });
      wireAutocomplete("route-end-input", "route-end-ac", (it) => { STATE.routeEnd = it; });

      body.querySelector("#use-current-btn").onclick = () => {
        STATE.routeStart = STATE.selectedInspect
          ? { name: STATE.selectedInspect.name, lat: STATE.selectedInspect.lat, lng: STATE.selectedInspect.lng }
          : { name: "Guwahati, Assam", lat: 26.1445, lng: 91.7362 };
        body.querySelector("#route-start-input").value = STATE.routeStart.name;
      };

      const presets = {
        "ghy-shl": [{ name: "Guwahati, Assam", lat: 26.1445, lng: 91.7362 }, { name: "Cherrapunji (Sohra), Meghalaya", lat: 25.2702, lng: 91.7323 }],
        "dim-koh": [{ name: "Dimapur, Nagaland", lat: 25.9091, lng: 93.7266 }, { name: "Kohima, Nagaland", lat: 25.6751, lng: 94.1086 }],
        "gtok-mng": [{ name: "Gangtok, Sikkim", lat: 27.3389, lng: 88.6065 }, { name: "Mangan, Sikkim", lat: 27.5097, lng: 88.5322 }],
        "shl-slc": [{ name: "Shillong, Meghalaya", lat: 25.5788, lng: 91.8933 }, { name: "Silchar, Assam", lat: 24.8333, lng: 92.7789 }],
      };
      body.querySelectorAll("[data-preset]").forEach((b) => {
        b.onclick = () => {
          const [s, e] = presets[b.dataset.preset];
          STATE.routeStart = s;
          STATE.routeEnd = e;
          body.querySelector("#route-start-input").value = s.name;
          body.querySelector("#route-end-input").value = e.name;
          analyzeSelectedRoute();
        };
      });

      body.querySelector("#check-route-btn").onclick = analyzeSelectedRoute;
      bindRouteResultButtons();
    } else if (kind === "report") {
      titleEl.innerHTML = `<i data-lucide="alert-triangle" style="color:var(--accent-amber);"></i><span>${esc(t("nav_report"))}</span>`;
      const coordText = STATE.reportCoords
        ? `Pinned: ${STATE.reportCoords.lat.toFixed(5)}, ${STATE.reportCoords.lng.toFixed(5)}`
        : "Click anywhere on the globe to pin exact hazard coordinates.";
      body.innerHTML = `
        <div id="report-coords-display" style="padding:8px 10px;border-radius:9px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.28);font-size:11px;color:${STATE.reportCoords ? "#6ee7b7" : "#a7f3d0"};">
          ${esc(coordText)}
        </div>
        <div>
          <label class="field-label">Incident Category</label>
          <div class="chip-grid">
            ${["Landslide", "Road Blockage", "Road Crack", "Rockfall", "Flash Flood", "Other Hazard"]
              .map((c) => `<button type="button" class="chip-btn ${STATE.reportCategory === c ? "selected" : ""}" data-cat="${c}">${c}</button>`)
              .join("")}
          </div>
        </div>
        <div>
          <label class="field-label">Severity Level</label>
          <div class="chip-grid chip-grid-3">
            ${["Low", "Medium", "High"]
              .map((s) => `<button type="button" class="chip-btn ${STATE.reportSeverity === s ? `selected-sev-${s.toLowerCase()}` : ""}" data-sev="${s}">${s}</button>`)
              .join("")}
          </div>
        </div>
        <div>
          <label class="field-label">Your Name / Unit (Optional)</label>
          <input class="input" id="rep-name" placeholder="e.g. SDRF Team / Local Resident" />
        </div>
        <div>
          <label class="field-label">Observations</label>
          <textarea class="textarea" id="rep-desc" placeholder="Describe cracks, slope movement, water seepage or blocked lanes..."></textarea>
        </div>
        <div>
          <label class="field-label">Geo-Tagged Photo / Video Evidence</label>
          <div class="upload-box" id="media-drop-box">
            <i data-lucide="camera" style="width:18px;height:18px;margin-bottom:4px;"></i>
            <div>Tap to attach photo or short video</div>
            <input type="file" id="rep-media" accept="image/*,video/*" style="display:none;" />
            <img id="media-preview" alt="Evidence preview" />
          </div>
        </div>
        <button class="btn btn-emerald btn-block" id="rep-submit-btn">
          <i data-lucide="send" style="width:14px;height:14px;"></i>
          <span>${isOffline() ? "Save Offline (Auto-Sync Later)" : esc(t("transmit"))}</span>
        </button>
      `;

      body.querySelectorAll("[data-cat]").forEach((b) => {
        b.onclick = () => {
          STATE.reportCategory = b.dataset.cat;
          body.querySelectorAll("[data-cat]").forEach((x) => x.classList.toggle("selected", x === b));
        };
      });
      body.querySelectorAll("[data-sev]").forEach((b) => {
        b.onclick = () => {
          STATE.reportSeverity = b.dataset.sev;
          body.querySelectorAll("[data-sev]").forEach((x) => x.className = "chip-btn");
          b.classList.add(`selected-sev-${b.dataset.sev.toLowerCase()}`);
        };
      });
      const fileInput = body.querySelector("#rep-media");
      body.querySelector("#media-drop-box").onclick = () => fileInput.click();
      fileInput.onchange = () => {
        const f = fileInput.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          STATE.reportMediaData = reader.result;
          STATE.reportMediaType = f.type.startsWith("video") ? "video" : "image";
          const img = body.querySelector("#media-preview");
          if (STATE.reportMediaType === "image") {
            img.src = reader.result;
            img.style.display = "block";
          } else {
            img.style.display = "none";
            toast(`Video attached: ${f.name}`);
          }
        };
        reader.readAsDataURL(f);
      };

      body.querySelector("#rep-submit-btn").onclick = submitIncidentReport;
    } else if (kind === "hotspots") {
      titleEl.innerHTML = `<i data-lucide="star" style="color:var(--accent-amber);"></i><span>${esc(t("nav_hotspots"))}</span>`;
      if (!STATE.hotspots.length) {
        body.innerHTML = `<div style="text-align:center;padding:28px 10px;color:var(--text-secondary);font-size:12px;line-height:1.55;">
          <i data-lucide="star" style="width:28px;height:28px;opacity:0.35;margin-bottom:8px;"></i>
          <div>${esc(t("no_hotspots"))}</div>
        </div>`;
      } else {
        body.innerHTML = STATE.hotspots
          .map((h) => `
            <div class="pin-card" data-hs-fly="${h.lat},${h.lng},${esc(h.name)}">
              <div class="pin-card-head">
                <span class="pin-card-title">${esc(h.name)}</span>
                <button class="icon-close" data-del-hs="${h.id}" title="Remove"><i data-lucide="trash-2" style="width:13px;height:13px;color:#f87171;"></i></button>
              </div>
              <div class="pin-card-sub">${esc(h.state || "NER")} · Risk ${h.risk_score}/100 (${esc(h.risk_level)})</div>
              <div class="metric-bar"><div class="metric-fill" style="width:${h.risk_score}%;background:${riskColor(h.risk_score)};"></div></div>
            </div>
          `)
          .join("");
        body.querySelectorAll("[data-hs-fly]").forEach((el) => {
          el.onclick = () => {
            const [la, ln, nm] = el.dataset.hsFly.split(",");
            inspectLocation(Number(la), Number(ln), nm, true);
          };
        });
        body.querySelectorAll("[data-del-hs]").forEach((btn) => {
          btn.onclick = async (ev) => {
            ev.stopPropagation();
            await fetch(`/api/hotspots/${btn.dataset.delHs}`, { method: "DELETE" });
            await loadHotspots();
            toast("Hotspot removed");
          };
        });
      }
    }
    refreshIcons();
  }

  function wireAutocomplete(inputId, listId, onPick) {
    const input = document.getElementById(inputId);
    const list = document.getElementById(listId);
    if (!input || !list) return;
    let timer = null;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      timer = setTimeout(async () => {
        try {
          const resp = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
          const data = await resp.json();
          const items = data.results || [];
          list.innerHTML = items.length
            ? items.map((it, i) => `<div class="ac-item" data-i="${i}">${esc(it.name)}<small>${it.lat.toFixed(3)}, ${it.lng.toFixed(3)} · ${esc(it.state || "NER")}</small></div>`).join("")
            : `<div class="ac-item" style="color:var(--text-muted);">No matching NER locations</div>`;
          list.classList.add("open");
          list.querySelectorAll("[data-i]").forEach((el) => {
            el.onclick = () => {
              const chosen = items[Number(el.dataset.i)];
              input.value = chosen.name;
              list.classList.remove("open");
              onPick(chosen);
            };
          });
        } catch {
          list.classList.remove("open");
        }
      }, 180);
    });
    document.addEventListener("click", (e) => {
      if (!input.contains(e.target) && !list.contains(e.target)) list.classList.remove("open");
    });
  }

  /* ======================== SAFE ROUTE PLANNER ======================== */
  async function analyzeSelectedRoute() {
    if (!STATE.routeStart || !STATE.routeEnd) {
      toast("Pick both start & destination (or click a quick corridor)", "warn");
      return;
    }
    const btn = document.getElementById("check-route-btn");
    if (btn) btn.innerHTML = `<span class="spinner"></span><span>Analyzing Route Risk...</span>`;
    try {
      const resp = await fetch("/api/route/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start: STATE.routeStart, end: STATE.routeEnd, timeline: STATE.timeline }),
      });
      const route = await resp.json();
      STATE.activeRoute = route;
      drawRouteOnMap(route);
      const box = document.getElementById("route-result-box");
      if (box) {
        box.innerHTML = renderRouteResultHTML();
        bindRouteResultButtons();
        refreshIcons();
      }
      toast(`Route analyzed · Max Risk ${route.max_risk_score}/100`);
    } catch {
      toast("Route analysis unavailable right now", "err");
    } finally {
      if (btn) btn.innerHTML = `<i data-lucide="scan-line" style="width:14px;height:14px;"></i><span>${esc(t("check_route"))}</span>`;
      refreshIcons();
    }
  }

  function drawRouteOnMap(route) {
    if (!map || !map.getSource("route-segments")) return;
    map.getSource("route-segments").setData(route.segments);
    routePointMarkers.forEach((m) => m.remove());
    routePointMarkers = [];

    // Highlight top warning pins along corridor
    for (const w of route.risk_warnings || []) {
      const el = document.createElement("div");
      el.className = `zone-marker ${riskClass(w.risk_score)}`;
      el.style.width = "11px";
      el.style.height = "11px";
      el.setAttribute("data-label", `${Math.round(w.risk_score)}`);
      el.onclick = (e) => {
        e.stopPropagation();
        showInspectData(w);
      };
      routePointMarkers.push(new maplibregl.Marker({ element: el }).setLngLat([w.lng, w.lat]).addTo(map));
    }

    const bounds = new maplibregl.LngLatBounds();
    route.coordinates.forEach((c) => bounds.extend(c));
    map.fitBounds(bounds, { padding: { top: 90, bottom: 90, left: 390, right: 320 }, pitch: 38, duration: 1500 });
  }

  function renderRouteResultHTML() {
    const r = STATE.activeRoute;
    if (!r) return `<div style="font-size:11px;color:var(--text-muted);text-align:center;padding:8px 0;">Enter origin & destination to scan landslide hazards along every mountain segment.</div>`;
    return `
      <div class="route-summary">
        <div class="route-stat-row"><span>Total Distance</span><strong>${r.total_distance_km} km</strong></div>
        <div class="route-stat-row"><span>Est. Duration</span><strong>${r.estimated_duration_min} min</strong></div>
        <div class="route-stat-row"><span>Max Landslide Risk</span><strong style="color:${riskColor(r.max_risk_score)};">${r.max_risk_score}/100</strong></div>
        <div class="route-stat-row"><span>Status</span><strong>${esc(r.overall_status)}</strong></div>
        <button class="btn btn-ghost btn-sm btn-block" id="route-pdf-btn" style="margin-top:6px;">
          <i data-lucide="file-text" style="width:13px;height:13px;"></i>
          <span>Export PDF Report</span>
        </button>
      </div>
      <label class="field-label" style="margin-top:8px;">Route Details (${(r.risk_warnings || []).length} Risk Alerts)</label>
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${(r.risk_warnings.length ? r.risk_warnings : r.checkpoints.slice(0, 4)).map((w, i) => `
          <div class="pin-card" data-rp="${i}">
            <div class="pin-card-head">
              <span class="pin-card-title">${i + 1}. ${esc((w.name || "").slice(0, 22))}</span>
              <span class="risk-pill risk-${riskClass(w.risk_score)}" style="font-size:10px;padding:2px 6px;">${w.risk_score}/100</span>
            </div>
            <div class="pin-card-sub" style="margin:0;">${w.distance_km} km · ${esc(w.recommended_action)}</div>
          </div>
        `).join("")}
      </div>
    `;
  }

  function bindRouteResultButtons() {
    const r = STATE.activeRoute;
    if (!r) return;
    const pdfBtn = document.getElementById("route-pdf-btn");
    if (pdfBtn) pdfBtn.onclick = () => { window.PDFExporter.exportRoute(r); toast("PDF Route Risk Report downloaded"); };
    const list = r.risk_warnings.length ? r.risk_warnings : r.checkpoints.slice(0, 4);
    document.querySelectorAll("[data-rp]").forEach((el) => {
      el.onclick = () => {
        const w = list[Number(el.dataset.rp)];
        if (w) {
          map.flyTo({ center: [w.lng, w.lat], zoom: 11.2, pitch: 44, duration: 1100 });
          showInspectData(w);
        }
      };
    });
  }

  /* ======================== INCIDENT REPORTING ======================== */
  async function submitIncidentReport() {
    const coords = STATE.reportCoords || (STATE.selectedInspect ? { lat: STATE.selectedInspect.lat, lng: STATE.selectedInspect.lng } : { lat: 25.5788, lng: 91.8933 });
    const payload = {
      client_id: `cli-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      category: STATE.reportCategory,
      severity: STATE.reportSeverity,
      lat: coords.lat,
      lng: coords.lng,
      location_name: STATE.selectedInspect ? STATE.selectedInspect.name : `Field Report (${coords.lat.toFixed(3)}, ${coords.lng.toFixed(3)})`,
      reporter: document.getElementById("rep-name")?.value.trim() || "Anonymous Field Reporter",
      description: document.getElementById("rep-desc")?.value.trim() || `${STATE.reportCategory} observed at ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}.`,
      media_data: STATE.reportMediaData,
      source: "community",
      created_at: new Date().toISOString(),
    };

    if (isOffline()) {
      const q = getQueue();
      q.push(payload);
      setQueue(q);
      toast("Saved locally (Offline Mode) — will auto-sync when online!", "warn");
      STATE.reportMediaData = null;
      await loadIncidents();
      return;
    }

    try {
      const resp = await fetch("/api/incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) throw new Error("Failed");
      toast("Hazard report transmitted to LANDguard3 command!");
      STATE.reportMediaData = null;
      document.getElementById("rep-desc").value = "";
      const preview = document.getElementById("media-preview");
      if (preview) preview.style.display = "none";
      await loadIncidents();
      map.flyTo({ center: [coords.lng, coords.lat], zoom: 10.6, duration: 1000 });
    } catch {
      const q = getQueue();
      q.push(payload);
      setQueue(q);
      toast("Connection lost — queued offline for auto-sync", "warn");
    }
  }

  /* ======================== COMMUNITY ALERTS FEED ======================== */
  function renderAlertsFeed() {
    const list = document.getElementById("alerts-feed-list");
    const queued = getQueue().map((q, i) => ({ ...q, id: `q-${i}`, status: "Offline Queued" }));
    const combined = [...queued, ...STATE.incidents];
    list.innerHTML = combined
      .map((a) => {
        const sevCls = a.severity === "High" ? "risk-critical" : a.severity === "Medium" ? "risk-moderate" : "risk-low";
        return `
          <div class="alert-item" data-inc-fly="${a.lat},${a.lng},${esc(a.location_name || a.category)}">
            <div class="alert-item-head">
              <span class="alert-cat">${esc(a.category)}</span>
              <span class="risk-pill ${sevCls}" style="font-size:9px;padding:2px 6px;">${esc((a.severity || "Medium").toUpperCase())} RISK</span>
            </div>
            ${a.media_path && a.media_type !== "video" ? `<img class="alert-thumb" src="${esc(a.media_path)}" alt="Field evidence" />` : ""}
            <div class="alert-desc">${esc(a.description)}</div>
            <div class="alert-foot">
              <span>${esc(a.reporter || "Reporter")} ${a.status === "Offline Queued" ? "· ⏳ Queued" : ""}</span>
              <span>${Number(a.lat).toFixed(3)}, ${Number(a.lng).toFixed(3)} · ${timeAgo(a.created_at)}</span>
            </div>
          </div>
        `;
      })
      .join("");
    list.querySelectorAll("[data-inc-fly]").forEach((el) => {
      el.onclick = () => {
        const [la, ln, nm] = el.dataset.incFly.split(",");
        inspectLocation(Number(la), Number(ln), nm, true);
      };
    });
  }

  /* ======================== AI ADVISOR CHAT ======================== */
  function appendChatBubble(text, role = "bot") {
    const box = document.getElementById("chat-messages");
    const el = document.createElement("div");
    el.className = `chat-bubble ${role}`;
    el.innerHTML = esc(text).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>").replace(/`(.*?)`/g, "<code style='color:#6ee7b7;'>$1</code>");

    if (role === "bot") {
      const actions = document.createElement("div");
      actions.className = "chat-bubble-actions";
      actions.innerHTML = `
        <button class="bubble-mini-btn speak-btn"><i data-lucide="volume-2" style="width:11px;height:11px;"></i> Speak</button>
        <button class="bubble-mini-btn copy-btn"><i data-lucide="copy" style="width:11px;height:11px;"></i> Copy</button>
      `;
      actions.querySelector(".speak-btn").onclick = () => {
        if ("speechSynthesis" in window) {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(text.replace(/[*`#]/g, ""));
          u.rate = 1.02;
          window.speechSynthesis.speak(u);
        }
      };
      actions.querySelector(".copy-btn").onclick = () => {
        navigator.clipboard?.writeText(text);
        toast("Copied AI advisory");
      };
      el.appendChild(actions);
    }
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
    refreshIcons();
  }

  async function sendChat(msgOverride = null) {
    const input = document.getElementById("chat-input");
    const msg = (msgOverride ?? input.value).trim();
    if (!msg) return;
    input.value = "";
    appendChatBubble(msg, "user");
    try {
      const resp = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: msg, context: STATE.selectedInspect || {}, timeline: STATE.timeline }),
      });
      const data = await resp.json();
      appendChatBubble(data.reply, "bot");
    } catch {
      appendChatBubble("Currently offline — cached RF-ML telemetry remains available inside the Terrain Inspector and Safe Route Planner.", "bot");
    }
  }

  /* ======================== COMMAND CENTER DASHBOARD ======================== */
  async function openDashboard() {
    document.getElementById("dashboard-modal").classList.add("open");
    await refreshDashboard();
    if (STATE.sensorTimer) clearInterval(STATE.sensorTimer);
    STATE.sensorTimer = setInterval(refreshSensorsOnly, 10000);
  }

  function closeDashboard() {
    document.getElementById("dashboard-modal").classList.remove("open");
    if (STATE.sensorTimer) { clearInterval(STATE.sensorTimer); STATE.sensorTimer = null; }
  }

  async function refreshDashboard() {
    try {
      const resp = await fetch(`/api/dashboard?timeline=${STATE.timeline}`);
      const d = await resp.json();
      const tlObj = STATE.config?.timelines?.find((x) => x.id === STATE.timeline);
      document.getElementById("dash-timeline-pill").textContent = (tlObj?.label || "TODAY").toUpperCase();
      document.getElementById("dash-ml-pill").textContent = `Acc ${d.ml_metrics.accuracy}% · F1 ${d.ml_metrics.f1_score}%`;

      document.getElementById("dash-kpis").innerHTML = `
        <div class="kpi-box"><div class="kpi-label">Monitored Zones</div><div class="kpi-val">${d.total_zones}</div><div class="kpi-sub">Across all 8 NER states</div></div>
        <div class="kpi-box"><div class="kpi-label">Critical / High</div><div class="kpi-val" style="color:#f87171;">${d.severity_counts.Critical + d.severity_counts.High}</div><div class="kpi-sub">${d.severity_counts.Critical} critical active</div></div>
        <div class="kpi-box"><div class="kpi-label">Blocked / Restricted</div><div class="kpi-val" style="color:#fbbf24;">${d.road_counts.Blocked} / ${d.road_counts.Restricted}</div><div class="kpi-sub">${d.road_counts.Open} highways open</div></div>
        <div class="kpi-box"><div class="kpi-label">Field Reports</div><div class="kpi-val" style="color:#38bdf8;">${d.total_incidents}</div><div class="kpi-sub">${getQueue().length} queued offline</div></div>
        <div class="kpi-box"><div class="kpi-label">ML Accuracy</div><div class="kpi-val" style="color:#34d399;">${d.ml_metrics.accuracy}%</div><div class="kpi-sub">R² ${d.ml_metrics.r2} · ${d.ml_metrics.n_trees} trees</div></div>
      `;

      renderDashboardCharts(d);

      document.getElementById("roads-table").innerHTML = `
        <thead><tr><th>Highway</th><th>Corridor</th><th>State</th><th>Risk Score</th><th>Status</th></tr></thead>
        <tbody>
          ${d.road_corridors.map((r) => `
            <tr style="cursor:pointer;" data-dash-fly="${r.lat},${r.lng},${esc(r.name)}">
              <td><strong>${esc(r.highway)}</strong></td>
              <td>${esc(r.name)}</td>
              <td>${esc(r.state)}</td>
              <td><span class="risk-pill risk-${riskClass(r.risk_score)}" style="font-size:10px;">${r.risk_score}/100</span></td>
              <td><span class="status-chip status-${r.status.toLowerCase()}">${esc(r.status)}</span></td>
            </tr>
          `).join("")}
        </tbody>
      `;

      document.getElementById("priority-table").innerHTML = `
        <thead><tr><th>#</th><th>Priority Corridor</th><th>State</th><th>Pop. at Risk</th><th>Road</th><th>Priority</th><th>Nearest Force</th></tr></thead>
        <tbody>
          ${d.priority_matrix.map((p, i) => `
            <tr style="cursor:pointer;" data-dash-fly="${p.lat},${p.lng},${esc(p.name)}">
              <td><strong>${i + 1}</strong></td>
              <td>${esc(p.name)}</td>
              <td>${esc(p.state)}</td>
              <td>${p.population_at_risk.toLocaleString()}</td>
              <td><span class="status-chip status-${p.road_status.toLowerCase()}">${esc(p.road_status)}</span></td>
              <td><strong style="color:${riskColor(p.priority_score)};">${p.priority_score}</strong></td>
              <td style="font-size:11px;color:var(--text-secondary);">${esc(p.nearest_unit)}</td>
            </tr>
          `).join("")}
        </tbody>
      `;

      document.querySelectorAll("[data-dash-fly]").forEach((row) => {
        row.onclick = () => {
          const [la, ln, nm] = row.dataset.dashFly.split(",");
          closeDashboard();
          inspectLocation(Number(la), Number(ln), nm, true);
        };
      });

      renderSensorsTable(d.sensors, "Live");
      document.getElementById("feeds-grid").innerHTML = d.data_feeds
        .map((f) => `
          <div class="kpi-box">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
              <strong style="font-size:12px;">${esc(f.name)}</strong>
              <span class="status-chip status-active">${esc(f.status)}</span>
            </div>
            <div style="font-size:11px;color:var(--text-secondary);">${esc(f.category)} · ${esc(f.coverage)}</div>
            <div style="font-size:10px;color:#34d399;margin-top:4px;">Latency: ${esc(f.latency)}</div>
          </div>
        `).join("");
    } catch {
      toast("Unable to load dashboard analytics", "warn");
    }
  }

  async function refreshSensorsOnly() {
    try {
      const resp = await fetch("/api/sensors");
      const data = await resp.json();
      renderSensorsTable(data.sensors, data.timestamp);
    } catch {}
  }

  function renderSensorsTable(sensors, ts) {
    document.getElementById("sensor-ts").textContent = `Updated ${ts}`;
    document.getElementById("sensors-table").innerHTML = `
      <thead><tr><th>Sensor ID</th><th>Station</th><th>State</th><th>Moisture</th><th>Rain (mm/h)</th><th>Tilt</th><th>Pore P.</th><th>Battery / Link</th><th>Status</th></tr></thead>
      <tbody>
        ${sensors.map((s) => `
          <tr>
            <td><code>${esc(s.id)}</code></td>
            <td>${esc(s.name)}</td>
            <td>${esc(s.state)}</td>
            <td><strong>${s.soil_moisture_pct}%</strong></td>
            <td>${s.rain_mm_hr}</td>
            <td>${s.tilt_deg}°</td>
            <td>${s.pore_pressure_kpa} kPa</td>
            <td style="font-size:10.5px;color:var(--text-secondary);">${s.battery}% · ${esc(s.signal)}</td>
            <td><span class="status-chip status-${s.status.toLowerCase()}">${esc(s.status)}</span></td>
          </tr>
        `).join("")}
      </tbody>
    `;
  }

  function destroyChart(id) {
    if (STATE.charts[id]) { STATE.charts[id].destroy(); delete STATE.charts[id]; }
  }

  function renderDashboardCharts(d) {
    if (!window.Chart) return;
    Chart.defaults.color = "#94a3b8";
    Chart.defaults.borderColor = "rgba(255,255,255,0.08)";

    destroyChart("forecast");
    STATE.charts.forecast = new Chart(document.getElementById("chart-forecast"), {
      type: "line",
      data: {
        labels: d.forecast_curve.map((x) => x.label),
        datasets: [
          {
            label: "Avg Risk Score",
            data: d.forecast_curve.map((x) => x.avg_risk),
            borderColor: "#ef4444",
            backgroundColor: "rgba(239,68,68,0.16)",
            fill: true,
            tension: 0.35,
            yAxisID: "y",
          },
          {
            label: "Avg Rainfall 24h (mm)",
            data: d.forecast_curve.map((x) => x.avg_rain_24h),
            borderColor: "#38bdf8",
            backgroundColor: "rgba(56,189,248,0.28)",
            type: "bar",
            borderRadius: 5,
            yAxisID: "y1",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: { beginAtZero: true, max: 100, title: { display: true, text: "Risk" } },
          y1: { position: "right", beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: "mm" } },
        },
      },
    });

    destroyChart("severity");
    STATE.charts.severity = new Chart(document.getElementById("chart-severity"), {
      type: "doughnut",
      data: {
        labels: ["Critical", "High", "Moderate", "Low"],
        datasets: [{
          data: [d.severity_counts.Critical, d.severity_counts.High, d.severity_counts.Moderate, d.severity_counts.Low],
          backgroundColor: ["#ef4444", "#f97316", "#f59e0b", "#10b981"],
          borderWidth: 0,
        }],
      },
      options: { responsive: true, maintainAspectRatio: false, cutout: "66%" },
    });

    destroyChart("states");
    STATE.charts.states = new Chart(document.getElementById("chart-states"), {
      type: "bar",
      data: {
        labels: d.state_summary.map((s) => s.state),
        datasets: [{
          label: "Max Risk Score",
          data: d.state_summary.map((s) => s.max_risk),
          backgroundColor: d.state_summary.map((s) => riskColor(s.max_risk)),
          borderRadius: 5,
        }],
      },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, scales: { x: { max: 100, beginAtZero: true } } },
    });

    destroyChart("features");
    const feats = Object.entries(d.feature_importance).sort((a, b) => b[1] - a[1]).slice(0, 7);
    STATE.charts.features = new Chart(document.getElementById("chart-features"), {
      type: "bar",
      data: {
        labels: feats.map(([k]) => k.replace(/_/g, " ")),
        datasets: [{ label: "Importance %", data: feats.map(([, v]) => v), backgroundColor: "#10b981", borderRadius: 5 }],
      },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false },
    });
  }

  /* ======================== MULTILINGUAL ALERT BROADCAST ======================== */
  function updateBroadcastPreview() {
    const sel = document.getElementById("bc-zone");
    const z = STATE.zones.find((x) => x.id === sel.value) || STATE.selectedInspect || STATE.zones[0];
    if (!z) return;
    const lang = document.getElementById("bc-lang").value;
    const sev = document.getElementById("bc-severity").value;
    const tpl = (STATE.config?.sms_templates && STATE.config.sms_templates[lang]) || "LANDguard3 {severity} ALERT: Risk {score}/100 near {location} ({highway}).";
    document.getElementById("bc-message").value = tpl
      .replace("{severity}", sev)
      .replace("{score}", z.risk_score)
      .replace("{location}", z.name)
      .replace("{highway}", z.highway || "NH Corridor");
  }

  async function openBroadcastModal(preselectZone = null) {
    document.getElementById("broadcast-modal").classList.add("open");
    const sel = document.getElementById("bc-zone");
    sel.innerHTML = STATE.zones.map((z) => `<option value="${esc(z.id)}">${esc(z.name)} (${z.risk_score}/100)</option>`).join("");
    if (preselectZone && preselectZone.id) sel.value = preselectZone.id;
    document.getElementById("bc-lang").value = STATE.lang;
    updateBroadcastPreview();
    await loadAlertHistory();
  }

  async function loadAlertHistory() {
    try {
      const resp = await fetch("/api/alerts");
      const data = await resp.json();
      STATE.alertsHistory = data.alerts || [];
      document.getElementById("bc-history").innerHTML = STATE.alertsHistory.slice(0, 6)
        .map((a) => `
          <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:9px;padding:8px 10px;font-size:11px;">
            <div style="display:flex;justify-content:space-between;margin-bottom:3px;">
              <strong>${esc(a.title)}</strong>
              <span class="src-pill" style="font-size:9px;">${esc(a.language.toUpperCase())} · ${a.recipients.toLocaleString()} sent</span>
            </div>
            <div style="color:var(--text-secondary);line-height:1.35;">${esc(a.message)}</div>
          </div>
        `).join("");
    } catch {}
  }

  /* ======================== LANGUAGE SWITCHING ======================== */
  function applyLanguage(lang) {
    STATE.lang = lang;
    document.getElementById("lang-btn-label").textContent = (lang === "lus" ? "MZ" : lang.toUpperCase());
    document.querySelectorAll(".lang-opt").forEach((b) => b.classList.toggle("active", b.dataset.lang === lang));
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    if (STATE.activeDrawer) renderDrawer(STATE.activeDrawer);
    syncHotspotButtonState();
    document.getElementById("lang-popover").classList.remove("open");
    toast(`Language switched to ${lang.toUpperCase()}`);
  }

  /* ======================== WIRE UI EVENTS ======================== */
  function wireEvents() {
    document.querySelectorAll("[data-drawer]").forEach((btn) => {
      btn.onclick = () => openDrawer(btn.dataset.drawer);
    });
    document.getElementById("close-drawer-btn").onclick = closeDrawer;
    document.getElementById("close-inspect-btn").onclick = () => {
      document.getElementById("inspect-card").classList.remove("open");
    };

    document.getElementById("brand-home").onclick = () => {
      STATE.spinActive = false;
      map.flyTo({ center: [92.9, 25.8], zoom: 6.2, pitch: 46, duration: 1700 });
    };

    // Google Earth Navigation HUD
    document.getElementById("hud-tilt-btn").onclick = () => {
      if (!map) return;
      const targetPitch = map.getPitch() > 15 ? 0 : 58;
      map.easeTo({ pitch: targetPitch, duration: 750 });
    };
    document.getElementById("hud-north-btn").onclick = () => {
      if (!map) return;
      map.easeTo({ bearing: 0, duration: 600 });
    };
    document.getElementById("hud-spin-btn").onclick = () => {
      STATE.spinActive = !STATE.spinActive;
      if (STATE.spinActive && map.getZoom() >= 3.5) {
        map.flyTo({ center: [76.0, 22.0], zoom: 2.38, pitch: 24, bearing: 0, duration: 1400 });
      }
      updateGlobeHud();
    };
    document.getElementById("hud-zoom-in").onclick = () => map?.zoomIn({ duration: 400 });
    document.getElementById("hud-zoom-out").onclick = () => map?.zoomOut({ duration: 400 });

    // Basemap toggle
    document.querySelectorAll("[data-basemap]").forEach((b) => {
      b.onclick = () => setBasemap(b.dataset.basemap);
    });

    // Risk heatmap toggle
    const heatBtn = document.getElementById("toggle-heat-btn");
    heatBtn.classList.toggle("active-heat", STATE.heatmapOn);
    heatBtn.onclick = () => {
      STATE.heatmapOn = !STATE.heatmapOn;
      heatBtn.classList.toggle("active-heat", STATE.heatmapOn);
      if (map && map.getLayer("risk-heat-layer")) {
        map.setLayoutProperty("risk-heat-layer", "visibility", STATE.heatmapOn ? "visible" : "none");
      }
      toast(STATE.heatmapOn ? "Risk heatmap enabled" : "Risk heatmap hidden");
    };

    // Simulated offline mode toggle (for remote area demo!)
    document.getElementById("toggle-offline-btn").onclick = async () => {
      STATE.simulatedOffline = !STATE.simulatedOffline;
      updateNetworkUI();
      if (STATE.activeDrawer === "report") renderDrawer("report");
      if (STATE.simulatedOffline) {
        toast("Simulated Offline Mode ON — reports queue locally", "warn");
      } else {
        toast("Back Online — syncing any queued reports");
        await syncOfflineQueue();
        await loadZones();
      }
    };

    document.getElementById("sync-now-btn").onclick = syncOfflineQueue;
    window.addEventListener("online", () => { updateNetworkUI(); syncOfflineQueue(); });
    window.addEventListener("offline", () => { updateNetworkUI(); toast("Network lost — Offline Mode active", "warn"); });

    // Weather forecast timeline slider
    const slider = document.getElementById("timeline-slider");
    slider.addEventListener("input", async () => {
      STATE.timeline = Number(slider.value);
      const step = (STATE.config?.timelines || []).find((x) => x.id === STATE.timeline) || { label: "Today", note: "" };
      document.getElementById("timeline-badge").textContent = step.label.toUpperCase();
      document.getElementById("forecast-note").textContent = step.note;
      document.querySelectorAll("#timeline-labels span").forEach((s) => s.classList.toggle("active", Number(s.dataset.step) === STATE.timeline));
      await loadZones();
      if (STATE.selectedInspect) {
        inspectLocation(STATE.selectedInspect.lat, STATE.selectedInspect.lng, STATE.selectedInspect.name, false);
      }
      if (STATE.activeRoute) analyzeSelectedRoute();
    });

    // Terrain inspection buttons
    document.getElementById("insp-pdf-btn").onclick = () => {
      if (!STATE.selectedInspect) return;
      window.PDFExporter.exportInspection(STATE.selectedInspect);
      toast("Terrain Inspection PDF exported");
    };
    document.getElementById("insp-hotspot-btn").onclick = async () => {
      if (!STATE.selectedInspect) return;
      await fetch("/api/hotspots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(STATE.selectedInspect),
      });
      await loadHotspots();
      toast("Hotspot saved to My Hotspots");
    };
    document.getElementById("insp-alert-btn").onclick = () => openBroadcastModal(STATE.selectedInspect);

    // Load Demo Data button
    document.getElementById("load-demo-btn").onclick = async () => {
      STATE.spinActive = false;
      try {
        const resp = await fetch("/api/demo/load", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ timeline: STATE.timeline }),
        });
        const data = await resp.json();
        STATE.zones = data.zones || STATE.zones;
        STATE.incidents = data.incidents || STATE.incidents;
        renderZoneMarkers();
        renderIncidentMarkers();
        renderAlertsFeed();
        document.getElementById("alerts-count-badge").textContent = String(STATE.incidents.length);
        map.flyTo({ center: [92.6, 25.4], zoom: 6.45, pitch: 32, duration: 1800 });
        if (STATE.zones[0]) showInspectData(STATE.zones[0]);
        toast(`Loaded NER Demo Data (${STATE.zones.length} corridors · ${STATE.incidents.length} field reports)`);
      } catch {
        toast("Using cached demo corridors", "warn");
        map.flyTo({ center: [92.6, 25.4], zoom: 6.45, pitch: 32, duration: 1800 });
      }
    };

    // Reset Map button
    document.getElementById("reset-map-btn").onclick = () => {
      STATE.activeRoute = null;
      if (map.getSource("route-segments")) {
        map.getSource("route-segments").setData({ type: "FeatureCollection", features: [] });
      }
      routePointMarkers.forEach((m) => m.remove());
      routePointMarkers = [];
      if (customPinMarker) { customPinMarker.remove(); customPinMarker = null; }
      if (reportPinMarker) { reportPinMarker.remove(); reportPinMarker = null; }
      document.getElementById("inspect-card").classList.remove("open");
      closeDrawer();
      STATE.spinActive = true;
      map.flyTo({ center: [76.0, 22.0], zoom: 2.38, pitch: 24, bearing: 0, duration: 1500 });
      updateGlobeHud();
      toast("Google Earth globe view reset");
    };

    // Language switcher
    document.getElementById("lang-btn").onclick = (e) => {
      e.stopPropagation();
      document.getElementById("lang-popover").classList.toggle("open");
    };
    document.querySelectorAll(".lang-opt").forEach((b) => {
      b.onclick = () => applyLanguage(b.dataset.lang);
    });
    document.addEventListener("click", () => {
      document.getElementById("lang-popover").classList.remove("open");
    });

    // Bottom-right dock: AI Chat & Community Alerts
    document.getElementById("toggle-chat-btn").onclick = () => {
      document.getElementById("alerts-panel").classList.remove("open");
      document.getElementById("chat-panel").classList.toggle("open");
    };
    document.getElementById("close-chat-btn").onclick = () => document.getElementById("chat-panel").classList.remove("open");
    document.getElementById("chat-send-btn").onclick = () => sendChat();
    document.getElementById("chat-input").addEventListener("keydown", (e) => { if (e.key === "Enter") sendChat(); });
    document.querySelectorAll("[data-q]").forEach((chip) => {
      chip.onclick = () => sendChat(chip.dataset.q);
    });

    document.getElementById("toggle-alerts-btn").onclick = () => {
      document.getElementById("chat-panel").classList.remove("open");
      document.getElementById("alerts-panel").classList.toggle("open");
    };
    document.getElementById("close-alerts-btn").onclick = () => document.getElementById("alerts-panel").classList.remove("open");

    // Dashboard modal
    document.getElementById("open-dashboard-btn").onclick = openDashboard;
    document.getElementById("close-dashboard-btn").onclick = closeDashboard;
    document.getElementById("dashboard-modal").addEventListener("click", (e) => {
      if (e.target.id === "dashboard-modal") closeDashboard();
    });
    document.querySelectorAll(".dash-tab").forEach((tab) => {
      tab.onclick = () => {
        document.querySelectorAll(".dash-tab").forEach((tEl) => tEl.classList.toggle("active", tEl === tab));
        document.querySelectorAll(".dash-pane").forEach((p) => p.classList.toggle("active", p.id === `pane-${tab.dataset.tab}`));
      };
    });

    // Broadcast modal
    document.getElementById("open-broadcast-btn").onclick = () => openBroadcastModal(STATE.selectedInspect);
    document.getElementById("close-broadcast-btn").onclick = () => document.getElementById("broadcast-modal").classList.remove("open");
    document.getElementById("broadcast-modal").addEventListener("click", (e) => {
      if (e.target.id === "broadcast-modal") document.getElementById("broadcast-modal").classList.remove("open");
    });
    ["bc-zone", "bc-severity", "bc-lang"].forEach((id) => {
      document.getElementById(id).addEventListener("change", updateBroadcastPreview);
    });
    document.querySelectorAll(".bc-chan").forEach((ch) => {
      ch.onclick = () => ch.classList.toggle("selected");
    });
    document.getElementById("bc-send-btn").onclick = async () => {
      const z = STATE.zones.find((x) => x.id === document.getElementById("bc-zone").value) || STATE.zones[0];
      const channels = [...document.querySelectorAll(".bc-chan.selected")].map((x) => x.dataset.ch).join(", ") || "SMS";
      try {
        const resp = await fetch("/api/alerts/dispatch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            location_name: z?.name || "NER Zone",
            highway: z?.highway || "NH Corridor",
            risk_score: z?.risk_score || 75,
            severity: document.getElementById("bc-severity").value,
            language: document.getElementById("bc-lang").value,
            message: document.getElementById("bc-message").value,
            channels,
          }),
        });
        const data = await resp.json();
        toast(`Dispatched to ${data.alert.recipients.toLocaleString()} devices via ${channels}`);
        await loadAlertHistory();
      } catch {
        toast("Alert queued for dispatch once online", "warn");
      }
    };
  }

  /* ======================== BOOTSTRAP ======================== */
  async function boot() {
    initStarfield();
    refreshIcons();
    wireEvents();
    updateNetworkUI();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    appendChatBubble(
      "Hello! I am your **LANDguard3 AI Advisor**.\n\nAsk me anything about landslide risk scores, Factor of Safety, rainfall triggers, soil moisture, highway blockages, or emergency actions across North East India.",
      "bot"
    );

    await loadConfig();
    initMap();
    await Promise.all([loadZones(), loadIncidents(), loadHotspots()]);
  }

  window.addEventListener("DOMContentLoaded", boot);
})();
