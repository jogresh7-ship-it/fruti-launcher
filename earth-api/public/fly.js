// Earth Flight: fly a plane, walk, or float a free camera through the real world.
// Map: MapLibre GL + OpenFreeMap (buildings, water) or Esri World Imagery (satellite),
// with real mountains from Mapzen terrain tiles, cleaned up before use (see cleanTerrarium).
// 3D models, realistic water and live air traffic come from fly3d.js.
(() => {
  const served = location.protocol.startsWith("http");
  const call = (path) => (served ? fetch(path) : EarthAPI.handle(new Request("https://earth.local" + path)));
  async function api(path) {
    const res = await call(path);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.status);
    return body;
  }
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const RAD = Math.PI / 180;
  const M_PER_DEG = 111320;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  // ---------- places ----------
  const PLACES = [
    { name: "New York", sub: "Up Manhattan", lat: 40.6990, lon: -74.0205, heading: 25, alt: 230 },
    { name: "Paris", sub: "Eiffel Tower and the Seine", lat: 48.8500, lon: 2.2790, heading: 45, alt: 190 },
    { name: "Dubai", sub: "Burj Khalifa", lat: 25.1800, lon: 55.2550, heading: 40, alt: 420 },
    { name: "Tokyo", sub: "Shibuya to Shinjuku", lat: 35.6560, lon: 139.7000, heading: 345, alt: 260 },
    { name: "San Francisco", sub: "Golden Gate", lat: 37.8040, lon: -122.4300, heading: 285, alt: 200 },
    { name: "London", sub: "Along the Thames", lat: 51.4990, lon: -0.1210, heading: 70, alt: 180 },
    { name: "Rio de Janeiro", sub: "Sugarloaf and beaches", lat: -22.9720, lon: -43.1820, heading: 20, alt: 380 },
    { name: "Swiss Alps", sub: "Matterhorn, 4,478 m", lat: 45.9300, lon: 7.6600, heading: 0, alt: 3900 },
    { name: "Grand Canyon", sub: "South Rim", lat: 36.0570, lon: -112.1400, heading: 0, alt: 2400 },
  ];

  // ---------- map styles ----------
  const OFM = "https://tiles.openfreemap.org";
  const STYLES = {
    // Only shapes generated from the map data: plain ground, water and 3D buildings. No photos, roads or text.
    world: {
      version: 8,
      sources: {
        openmaptiles: { type: "vector", url: `${OFM}/planet`, attribution: "© OpenStreetMap contributors, OpenFreeMap" },
      },
      layers: [
        { id: "ground", type: "background", paint: { "background-color": "#9cc57a" } },
        { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water", paint: { "fill-color": "#2f6f9a" } },
        { id: "rivers", type: "line", source: "openmaptiles", "source-layer": "waterway",
          paint: { "line-color": "#2f6f9a", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 14, 4, 18, 14] } },
        { id: "buildings-3d", type: "fill-extrusion", source: "openmaptiles", "source-layer": "building", minzoom: 13,
          paint: {
            "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 8], 0, "#f4f1ea", 60, "#e6ddcc", 200, "#d8c6a8"],
            "fill-extrusion-height": ["coalesce", ["get", "render_height"], 8],
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-opacity": 0.95,
          } },
      ],
    },
    streets: `${OFM}/styles/liberty`,
    satellite: {
      version: 8,
      glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`,
      sources: {
        photo: { type: "raster", tileSize: 256, maxzoom: 19,
          tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
          attribution: "Imagery © Esri, Maxar, Earthstar Geographics" },
        labels: { type: "raster", tileSize: 256, maxzoom: 19,
          tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"] },
        openmaptiles: { type: "vector", url: `${OFM}/planet`, attribution: "© OpenStreetMap contributors, OpenFreeMap" },
      },
      layers: [
        { id: "photo", type: "raster", source: "photo" },
        { id: "labels", type: "raster", source: "labels" },
      ],
    },
  };

  // ---------- cleaned elevation tiles ----------
  // The raw terrain tiles contain sea-floor depths, broken points (around New York harbor there
  // are pits 1,600 m deep and hundreds of one-point spikes) and city blocks or piers baked in as
  // lumps 20-60 m high, which show up as fake mountains, cliffs and holes. Each tile is cleaned
  // before MapLibre sees it:
  //   1. everything below sea level becomes sea level;
  //   2. in flat country only, a morphological opening (min filter, then max filter) removes
  //      bumps narrower than about 65-150 m depending on the zoom (Manhattan's fake 59 m lumps
  //      drop to 18 m). Where the ground varies by 25 m or more, as in mountains, nothing changes;
  //   3. single points that stick out from flat neighbours (or by more than 150 m anywhere)
  //      take the neighbours' median.
  const DEM_TILES = "cleandem://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
  function cleanTerrarium(px, w, h, z) {
    const n = w * h, H = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
      H[i] = v < 0 ? 0 : v;
    }
    const r = z >= 15 ? 5 : z >= 14 ? 4 : z >= 13 ? 3 : z >= 12 ? 2 : z >= 11 ? 1 : 0;
    if (r) {
      const opened = minMax(minMax(H, w, h, r, Math.min), w, h, r, Math.max);
      // Only flatten in flat country (cities, plains): mountains keep every ridge and peak.
      const hi = minMax(opened, w, h, r * 2, Math.max), lo = minMax(opened, w, h, r * 2, Math.min);
      for (let i = 0; i < n; i++) if (hi[i] - lo[i] < 25) H[i] = opened[i];
    }
    if (z >= 10) {
      const limit = z >= 14 ? 5 : z >= 12 ? 10 : 25;
      const out = H.slice(), nb = new Float32Array(8);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          let k = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) nb[k++] = H[(y + dy) * w + x + dx];
          nb.sort();
          const med = (nb[3] + nb[4]) / 2, off = Math.abs(H[y * w + x] - med);
          // On flat ground a point that sticks out is a glitch; in mountains only a wild one is
          // (sharp real peaks stand well above their neighbours and must stay).
          if ((nb[7] - nb[0] < 25 && off > limit) || off > 150) out[y * w + x] = med;
        }
      }
      H.set(out);
    }
    for (let i = 0; i < n; i++) {
      const v = H[i] + 32768;
      px[i * 4] = Math.floor(v / 256); px[i * 4 + 1] = Math.floor(v) % 256; px[i * 4 + 2] = Math.floor((v % 1) * 256); px[i * 4 + 3] = 255;
    }
  }
  // Square min or max filter, done as a row pass and a column pass.
  function minMax(H, w, h, r, fn) {
    const tmp = new Float32Array(H.length), out = new Float32Array(H.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = H[y * w + x];
        for (let k = -r; k <= r; k++) v = fn(v, H[y * w + clamp(x + k, 0, w - 1)]);
        tmp[y * w + x] = v;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = tmp[y * w + x];
        for (let k = -r; k <= r; k++) v = fn(v, tmp[clamp(y + k, 0, h - 1) * w + x]);
        out[y * w + x] = v;
      }
    }
    return out;
  }
  // ---------- tiny PNG reader and writer (no canvas: browsers may add noise to canvas reads) ----------
  async function inflate(bytes) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  }
  async function deflate(bytes) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  }
  async function decodePNG(buf) {
    const b = new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let pos = 8, w = 0, h = 0, type = 0, depth = 0, interlace = 0;
    const idat = [];
    while (pos < b.length) {
      const len = dv.getUint32(pos), tag = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
      const data = b.subarray(pos + 8, pos + 8 + len);
      if (tag === "IHDR") { w = dv.getUint32(pos + 8); h = dv.getUint32(pos + 12); depth = data[8]; type = data[9]; interlace = data[12]; }
      else if (tag === "IDAT") idat.push(data);
      else if (tag === "IEND") break;
      pos += 12 + len;
    }
    if (depth !== 8 || (type !== 2 && type !== 6) || interlace) throw new Error("unsupported PNG");
    const ch = type === 6 ? 4 : 3, stride = w * ch;
    const raw = await inflate(await new Blob(idat).arrayBuffer());
    const px = new Uint8Array(w * h * 4), cur = new Uint8Array(stride), prev = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      for (let i = 0; i < stride; i++) {
        const a = i >= ch ? cur[i - ch] : 0, up = prev[i], c = i >= ch ? prev[i - ch] : 0;
        let v = row[i];
        if (f === 1) v += a;
        else if (f === 2) v += up;
        else if (f === 3) v += (a + up) >> 1;
        else if (f === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
        cur[i] = v & 255;
      }
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        px[o] = cur[x * ch]; px[o + 1] = cur[x * ch + 1]; px[o + 2] = cur[x * ch + 2]; px[o + 3] = ch === 4 ? cur[x * ch + 3] : 255;
      }
      prev.set(cur);
    }
    return { w, h, px };
  }
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function chunk(tag, data) {
    const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i);
    out.set(data, 8);
    let c = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
    dv.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
    return out;
  }
  async function encodePNG(w, h, px) { // RGB, filter "none" on every row
    const raw = new Uint8Array(h * (w * 3 + 1));
    for (let y = 0; y < h; y++) {
      const o = y * (w * 3 + 1);
      for (let x = 0; x < w; x++) { raw[o + 1 + x * 3] = px[(y * w + x) * 4]; raw[o + 2 + x * 3] = px[(y * w + x) * 4 + 1]; raw[o + 3 + x * 3] = px[(y * w + x) * 4 + 2]; }
    }
    const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
    dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 2;
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array(0))];
    return new Blob(parts).arrayBuffer();
  }
  // Elevation tiles are decoded and re-encoded with the code above, never through a canvas:
  // Brave, Safari and Firefox's privacy modes add random noise to canvas reads, and one wrong
  // bit in a terrain tile becomes a cliff hundreds of meters high.
  maplibregl.addProtocol("cleandem", async (params, abort) => {
    const res = await fetch(params.url.replace("cleandem://", "https://"), { signal: abort.signal });
    if (!res.ok) throw new Error(`elevation tile ${res.status}`);
    const { w, h, px } = await decodePNG(await res.arrayBuffer());
    cleanTerrarium(px, w, h, Number((params.url.match(/terrarium\/(\d+)\//) || [])[1] || 0));
    return { data: await encodePNG(w, h, px) };
  });

  // ---------- state ----------
  const params = new URLSearchParams(location.search);
  let start = PLACES[0];
  if (params.get("lat") && params.get("lon")) {
    const lat = Number(params.get("lat")), lon = Number(params.get("lon"));
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      start = { name: params.get("name") || "Your spot", sub: "From the map", lat, lon, heading: 0, alt: null };
    }
  }
  let styleName = "world";
  let travel = "plane"; // plane | walk | cam
  let mode = "free";    // free | race (race is for the plane)
  let camMode = 0;      // plane camera: 0 chase, 1 far chase, 2 cockpit
  // The thing you control. Walking uses lat/lon/alt as the feet, free cam as the eye.
  const plane = { lat: 0, lon: 0, alt: 300, heading: 0, pitch: 0, roll: 0, speed: 90, look: 0, vz: 0 };
  let state = "menu"; // menu | flying | paused | crashed | finished
  let ground = 0;
  let lastSafe = null;
  let lastFrame = 0;
  let swimming = false;
  const race = { cps: [], idx: 0, startTime: 0, elapsed: 0, marker: null };
  const EYE = 1.7; // meters
  let camView = { lon: 0, lat: 0, alt: 0 };

  // ---------- map ----------
  const map = new maplibregl.Map({
    container: "map", style: STYLES[styleName], center: [start.lon, start.lat], zoom: 15.5, pitch: 70, bearing: start.heading,
    maxPitch: 100, attributionControl: { compact: true }, interactive: false, fadeDuration: 0,
  });

  function addBuildings() {
    const style = map.getStyle();
    if (!style.sources.openmaptiles || style.layers.some((l) => l.type === "fill-extrusion")) return;
    map.addLayer({
      id: "buildings-3d", type: "fill-extrusion", source: "openmaptiles", "source-layer": "building", minzoom: 13,
      paint: {
        "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 8], 0, "#eadcc4", 40, "#d9b98f", 150, "#c98f6b"],
        "fill-extrusion-height": ["coalesce", ["get", "render_height"], 8],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0.92,
      },
    }, styleName === "satellite" ? "labels" : undefined);
  }

  map.on("style.load", () => {
    buildings.clear();
    try { map.setProjection({ type: "mercator" }); } catch { /* older styles */ }
    if (!map.getSource("dem")) {
      map.addSource("dem", { type: "raster-dem", encoding: "terrarium", tileSize: 256, maxzoom: 14, tiles: [DEM_TILES],
        attribution: "Elevation: Mapzen Terrain Tiles (AWS Open Data)" });
    }
    map.setTerrain({ source: "dem", exaggeration: 1 });
    if (!map.getSource("hills") && styleName !== "satellite") {
      map.addSource("hills", { type: "raster-dem", encoding: "terrarium", tileSize: 256, maxzoom: 14, tiles: [DEM_TILES] });
    }
    if (!map.getLayer("hillshade") && styleName !== "satellite") { // photos already have real shadows
      const before = map.getStyle().layers.find((l) => l.type === "symbol" || l.id === "labels" || l.id === "water")?.id;
      map.addLayer({ id: "hillshade", type: "hillshade", source: "hills",
        paint: { "hillshade-exaggeration": 0.45, "hillshade-shadow-color": "#2f4a3a", "hillshade-highlight-color": "#fffbe8", "hillshade-accent-color": "#5b6b4a" } }, before);
    }
    try {
      map.setSky({ "sky-color": "#4f9cf5", "horizon-color": "#cfe6ff", "fog-color": "#e3f0ff",
        "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.5, "atmosphere-blend": 0.9 });
    } catch { /* sky not supported */ }
    try { addBuildings(); } catch (e) { console.warn("buildings:", e); }
    styleReady = true;
    add3D();
  });

  // ---------- 3D models, water and air traffic (fly3d.js, a module that may load after this file) ----------
  let model3D = false; // true once the 3D plane replaces the flat picture
  const game3D = {
    plane: () => plane,
    camera: () => camView,
    ground: (lon, lat) => groundAt(lon, lat),
    flying: () => state === "flying",
    active: () => state !== "menu",
    showPlane: () => travel === "plane" && camMode !== 2 && state !== "menu",
    traffic: () => $("trafficToggle").checked,
    api,
    onPlaneReady() { model3D = true; $("plane").style.display = "none"; },
  };
  let styleReady = false;
  function add3D() {
    if (!window.EarthFlight3D || !styleReady) return;
    try { window.EarthFlight3D.addTo(map, game3D); } catch (e) { console.warn("3D models:", e); }
  }
  addEventListener("earthflight3d-ready", add3D);
  map.on("error", (e) => console.warn("map:", e.error?.message || e));

  // ---------- menu ----------
  function renderPlaces() {
    const list = start.alt === null ? [start, ...PLACES] : PLACES;
    $("places").innerHTML = "";
    for (const p of list) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "chip";
      b.setAttribute("aria-pressed", String(p === start));
      b.innerHTML = `${esc(p.name)}<small>${esc(p.sub || "")}</small>`;
      b.onclick = () => { start = p; renderPlaces(); preview(); };
      $("places").append(b);
    }
  }
  function pressGroup(rowId, attr, value) {
    document.querySelectorAll(`#${rowId} [${attr}]`).forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute(attr) === value)));
  }
  document.querySelectorAll("#styleRow [data-style]").forEach((b) => b.onclick = () => {
    styleName = b.dataset.style; pressGroup("styleRow", "data-style", styleName);
    styleReady = false;
    map.setStyle(STYLES[styleName]);
  });
  document.querySelectorAll("#travelRow [data-travel]").forEach((b) => b.onclick = () => {
    travel = b.dataset.travel; pressGroup("travelRow", "data-travel", travel);
    $("modeRow").hidden = travel !== "plane";
    if (travel !== "plane") { mode = "free"; pressGroup("modeRow", "data-mode", "free"); }
    $("takeoff").textContent = travel === "plane" ? "Take off" : travel === "walk" ? "Start walking" : "Start free camera";
  });
  document.querySelectorAll("#modeRow [data-mode]").forEach((b) => b.onclick = () => {
    mode = b.dataset.mode; pressGroup("modeRow", "data-mode", mode);
  });
  $("searchForm").onsubmit = async (e) => {
    e.preventDefault();
    const q = $("q").value.trim();
    const box = $("results");
    box.innerHTML = "";
    if (q.length < 2) return;
    box.textContent = "Searching…";
    try {
      const { results } = await api(`/api/geocode?q=${encodeURIComponent(q)}&count=5`);
      box.innerHTML = results.length ? "" : "No places found.";
      for (const r of results) {
        const b = document.createElement("button");
        b.type = "button"; b.className = "chip";
        b.innerHTML = `${esc(r.name)}<small>${esc([r.region, r.country].filter(Boolean).join(", "))}</small>`;
        b.onclick = () => {
          start = { name: r.name, sub: r.country || "", lat: r.lat, lon: r.lon, heading: 0, alt: null };
          box.innerHTML = ""; renderPlaces(); preview();
        };
        box.append(b);
      }
    } catch (err) { box.textContent = "Search failed: " + err.message; }
  };
  function preview() {
    map.jumpTo({ center: [start.lon, start.lat], zoom: 15, pitch: 65, bearing: start.heading || 0 });
  }

  // ---------- input ----------
  const keys = new Set();
  const stick = { x: 0, y: 0 };
  const touchBtn = { boost: false, brake: false };
  const mouse = { dx: 0, dy: 0 };
  addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();
    if (e.key === "Escape" || e.key === "p" || e.key === "P") { togglePause(); return; }
    if ((e.key === "c" || e.key === "C") && state === "flying" && travel === "plane") {
      camMode = (camMode + 1) % 3; $("plane").style.opacity = camMode === 2 ? 0 : 1;
    }
    keys.add(e.key.length === 1 ? e.key.toLowerCase() : e.key);
  });
  addEventListener("keyup", (e) => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
  addEventListener("blur", () => keys.clear());

  // Mouse look for walking and the free camera: click the world to capture the mouse.
  const canvas = map.getCanvas();
  canvas.addEventListener("click", () => {
    if (state === "flying" && travel !== "plane" && document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
  });
  addEventListener("mousemove", (e) => {
    if (document.pointerLockElement === canvas) { mouse.dx += e.movementX; mouse.dy += e.movementY; }
  });
  document.addEventListener("pointerlockchange", () => {
    $("lookHint").hidden = !(state === "flying" && travel !== "plane" && document.pointerLockElement !== canvas);
  });

  const stickEl = $("stick"), knob = $("knob");
  let stickId = null;
  function moveStick(e) {
    const r = stickEl.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const max = r.width / 2;
    const len = Math.min(max, Math.hypot(dx, dy)) / (Math.hypot(dx, dy) || 1);
    stick.x = clamp((dx * len) / max, -1, 1); stick.y = clamp((dy * len) / max, -1, 1);
    knob.style.transform = `translate(${stick.x * max * 0.7}px, ${stick.y * max * 0.7}px)`;
  }
  stickEl.addEventListener("pointerdown", (e) => { stickId = e.pointerId; stickEl.setPointerCapture(e.pointerId); moveStick(e); });
  stickEl.addEventListener("pointermove", (e) => { if (e.pointerId === stickId) moveStick(e); });
  const endStick = () => { stickId = null; stick.x = stick.y = 0; knob.style.transform = ""; };
  stickEl.addEventListener("pointerup", endStick);
  stickEl.addEventListener("pointercancel", endStick);
  for (const [id, k] of [["boostBtn", "boost"], ["brakeBtn", "brake"]]) {
    const el = $(id);
    el.addEventListener("pointerdown", (e) => { e.preventDefault(); touchBtn[k] = true; el.classList.add("on"); });
    const off = () => { touchBtn[k] = false; el.classList.remove("on"); };
    el.addEventListener("pointerup", off); el.addEventListener("pointercancel", off); el.addEventListener("pointerleave", off);
  }
  // On a phone, drag anywhere on the world to look around when walking or in free cam.
  let lookTouch = null;
  canvas.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch" && travel !== "plane") lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY }; });
  canvas.addEventListener("pointermove", (e) => {
    if (lookTouch && e.pointerId === lookTouch.id) { mouse.dx += (e.clientX - lookTouch.x) * 1.5; mouse.dy += (e.clientY - lookTouch.y) * 1.5; lookTouch.x = e.clientX; lookTouch.y = e.clientY; }
  });
  canvas.addEventListener("pointerup", () => (lookTouch = null));

  function readInput() {
    let turn = 0, climb = 0, boost = false, brake = false, up = 0;
    if (keys.has("ArrowLeft") || keys.has("a")) turn -= 1;
    if (keys.has("ArrowRight") || keys.has("d")) turn += 1;
    if (keys.has("ArrowUp") || keys.has("w")) climb += 1;
    if (keys.has("ArrowDown") || keys.has("s")) climb -= 1;
    if (keys.has("Shift")) boost = true;
    if (keys.has(" ")) brake = true;
    if (keys.has("e")) up += 1;
    if (keys.has("q") || keys.has("Control")) up -= 1;
    turn += stick.x; climb -= stick.y;
    boost ||= touchBtn.boost; brake ||= touchBtn.brake;
    let lookX = mouse.dx, lookY = mouse.dy;
    mouse.dx = mouse.dy = 0;
    const pad = navigator.getGamepads ? [...navigator.getGamepads()].find(Boolean) : null;
    if (pad) {
      const dz = (v) => (Math.abs(v) < 0.15 ? 0 : v);
      turn += dz(pad.axes[0] || 0); climb -= dz(pad.axes[1] || 0);
      lookX += dz(pad.axes[2] || 0) * 12; lookY += dz(pad.axes[3] || 0) * 12;
      boost ||= (pad.buttons[7]?.value || 0) > 0.3 || pad.buttons[0]?.pressed;
      brake ||= (pad.buttons[6]?.value || 0) > 0.3 || pad.buttons[1]?.pressed;
      if (pad.buttons[9]?.pressed && !readInput.startHeld) togglePause();
      readInput.startHeld = !!pad.buttons[9]?.pressed;
    }
    return { turn: clamp(turn, -1, 1), climb: clamp(climb, -1, 1), boost, brake, up, lookX, lookY };
  }

  // ---------- movement ----------
  function groundAt(lon, lat) {
    const h = map.queryTerrainElevation ? map.queryTerrainElevation([lon, lat]) : null;
    return Number.isFinite(h) ? Math.max(0, h) : 0;
  }
  function moveBy(obj, metersForward, metersRight, heading) {
    const h = heading * RAD;
    const north = metersForward * Math.cos(h) - metersRight * Math.sin(h);
    const east = metersForward * Math.sin(h) + metersRight * Math.cos(h);
    const lat = clamp(obj.lat + north / M_PER_DEG, -84, 84);
    let lon = obj.lon + east / (M_PER_DEG * Math.cos(lat * RAD));
    if (lon > 180) lon -= 360;
    if (lon < -180) lon += 360;
    return { lat, lon };
  }

  function placePlane(p) {
    plane.lat = p.lat; plane.lon = p.lon; plane.heading = p.heading || 0;
    plane.pitch = 0; plane.roll = 0; plane.look = 0; plane.vz = 0;
    const g = groundAt(p.lon, p.lat);
    if (travel === "walk") { plane.alt = g; plane.speed = 0; return; }
    plane.speed = travel === "cam" ? 0 : 90;
    plane.alt = p.alt ?? g + 250;
    if (plane.alt < g + 120) plane.alt = g + 250;
  }

  function stepPlane(dt, input) {
    const targetSpeed = input.boost ? 260 : input.brake ? 45 : 100; // m/s
    plane.speed += (targetSpeed - plane.speed) * Math.min(1, dt * (input.boost ? 0.9 : 0.6));
    plane.roll += (input.turn * 55 - plane.roll) * Math.min(1, dt * 3);
    plane.pitch += (input.climb * 28 - plane.pitch) * Math.min(1, dt * 2.5);
    plane.heading = (plane.heading + (plane.roll / 55) * 50 * dt + 360) % 360;
    const d = plane.speed * dt;
    plane.alt = Math.min(plane.alt + d * Math.sin(plane.pitch * RAD), 9000);
    Object.assign(plane, moveBy(plane, d * Math.cos(plane.pitch * RAD), 0, plane.heading));
    $("plane").classList.toggle("boost", input.boost);
  }

  function look(input) {
    plane.heading = (plane.heading + input.lookX * 0.15 + 360) % 360;
    plane.look = clamp(plane.look - input.lookY * 0.15, -85, 85);
  }

  function stepWalk(dt, input) {
    look(input);
    // Arrow keys turn when there is no mouse; A/D strafe when the mouse is captured.
    const strafing = document.pointerLockElement === canvas;
    if (!strafing) plane.heading = (plane.heading + input.turn * 90 * dt + 360) % 360;
    swimming = !!window.EarthFlight3D?.isWater(plane.lon, plane.lat);
    const speed = swimming ? 1.4 : input.boost ? 7 : 2.2;
    const fwd = input.climb * speed * dt, right = (strafing ? input.turn : 0) * speed * dt;
    plane.speed = Math.hypot(fwd, right) / Math.max(dt, 1e-6);
    if (fwd || right) {
      const next = moveBy(plane, fwd, right, plane.heading);
      const feet = plane.alt - groundAt(next.lon, next.lat);
      if (!insideBuilding(next.lon, next.lat, feet + 0.5)) Object.assign(plane, next); // walls stop you
    }
    const g = groundAt(plane.lon, plane.lat);
    if (swimming) { plane.alt = g; plane.vz = 0; return; }
    if (input.brake && plane.alt <= g + 0.05) plane.vz = 4.5; // jump
    plane.vz -= 9.81 * dt;
    plane.alt += plane.vz * dt;
    if (plane.alt <= g) { plane.alt = g; plane.vz = 0; }
  }

  function stepCam(dt, input) {
    look(input);
    const strafing = document.pointerLockElement === canvas;
    if (!strafing) plane.heading = (plane.heading + input.turn * 70 * dt + 360) % 360;
    const speed = input.boost ? 250 : 40;
    const p = plane.look * RAD;
    const fwd = input.climb * speed * dt;
    const next = moveBy(plane, fwd * Math.cos(p), (strafing ? input.turn : 0) * speed * dt, plane.heading);
    Object.assign(plane, next);
    plane.alt += (fwd * Math.sin(p) + input.up * speed * dt);
    plane.alt = clamp(plane.alt, groundAt(plane.lon, plane.lat) + 2, 9000);
    plane.speed = speed * (Math.abs(input.climb) + Math.abs(input.up) > 0 ? 1 : 0);
  }

  function updateCamera() {
    let camLon, camLat, camAlt, bearing, pitch, roll;
    if (travel === "plane") {
      const h = plane.heading * RAD;
      const big = model3D ? 1.7 : 1; // the 3D airliner is bigger than the flat picture
      const back = camMode === 0 ? (70 + plane.speed * 0.22) * big : camMode === 1 ? (260 + plane.speed * 0.4) * big : -2;
      const up = camMode === 0 ? (16 + plane.speed * 0.04) * big : camMode === 1 ? 90 * big : 0;
      camLat = plane.lat - (back * Math.cos(h)) / M_PER_DEG;
      camLon = plane.lon - (back * Math.sin(h)) / (M_PER_DEG * Math.cos(plane.lat * RAD));
      camAlt = Math.max(plane.alt + up, groundAt(camLon, camLat) + 5);
      const down = camMode === 2 ? 4 : Math.atan2(up, back) / RAD;
      pitch = clamp(90 - down + plane.pitch * 0.55, 0, 100);
      roll = plane.roll * (camMode === 2 ? 0.9 : 0.35);
      bearing = plane.heading;
      $("plane").style.transform = `rotate(${(plane.roll - roll).toFixed(1)}deg)`;
    } else {
      camLon = plane.lon; camLat = plane.lat;
      camAlt = plane.alt + (travel === "walk" ? (swimming ? 0.4 : EYE) : 0);
      bearing = plane.heading; pitch = clamp(90 + plane.look, 5, 175); roll = 0;
    }
    camView = { lon: camLon, lat: camLat, alt: camAlt };
    try {
      map.jumpTo(map.calculateCameraOptionsFromCameraLngLatAltRotation([camLon, camLat], camAlt, bearing, pitch, roll));
    } catch (e) { /* camera can fail for a frame while the style reloads */ }
  }

  // ---------- collisions ----------
  function inRing(pt, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  // MapLibre only returns buildings from tiles that are in view, and the camera looks ahead,
  // so the ground right under you is often off screen. We remember buildings as they come
  // into view and test against that memory.
  const buildings = new Map();
  const LANDMARK_SPOTS = [{ lon: 2.294481, lat: 48.858258, r: 90 }]; // Eiffel Tower: fly3d.js handles its shape
  function scanBuildings() {
    if (!map.getSource("openmaptiles")) return;
    const agl = plane.alt - ground;
    if (agl > 900) return;
    let feats;
    try {
      feats = map.querySourceFeatures("openmaptiles", {
        sourceLayer: "building",
        filter: [">=", ["coalesce", ["get", "render_height"], 8], Math.max(0, agl - 150)],
      });
    } catch { return; }
    for (const f of feats) {
      const g = f.geometry;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      for (const rings of polys) {
        if (!rings[0] || rings[0].length < 4) continue;
        let minX = 180, minY = 90, maxX = -180, maxY = -90;
        for (const [x, y] of rings[0]) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
        const key = `${minX.toFixed(6)},${minY.toFixed(6)},${maxX.toFixed(6)},${maxY.toFixed(6)}`;
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        if (LANDMARK_SPOTS.some((l) => Math.abs(cx - l.lon) < l.r / (M_PER_DEG * Math.cos(cy * RAD)) && Math.abs(cy - l.lat) < l.r / M_PER_DEG)) continue;
        if (!buildings.has(key)) {
          buildings.set(key, { rings, minX, minY, maxX, maxY,
            top: f.properties.render_height ?? 8, base: f.properties.render_min_height ?? 0 });
        }
      }
    }
    if (buildings.size > 20000) {
      for (const [k, b] of buildings) {
        if (Math.abs(b.minY - plane.lat) > 0.03 || Math.abs(b.minX - plane.lon) > 0.04) buildings.delete(k);
      }
    }
  }
  function insideBuilding(x, y, agl) {
    const pt = [x, y];
    for (const b of buildings.values()) {
      if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
      if (agl < b.top && agl > b.base - 2 && inRing(pt, b.rings[0]) && !b.rings.slice(1).some((hole) => inRing(pt, hole))) return b.top;
    }
    return null;
  }
  const hitBuilding = () => insideBuilding(plane.lon, plane.lat, plane.alt - ground);

  function crash(what, name) {
    state = "crashed";
    document.exitPointerLock?.();
    $("crashTitle").textContent = what === "landmark" ? `You hit the ${name}!` : what === "plane" ? `You hit ${name}!` : what === "tree" ? "You flew into the trees!" :
      what === "building" ? "You hit a building!" : what === "water" ? "Splash! You hit the water." : "You hit the ground!";
    $("crashText").textContent = `${placeLabel || "Somewhere on Earth"} · ${Math.round(plane.speed * 3.6)} km/h`;
    $("crash").hidden = false;
  }

  // ---------- race ----------
  function distanceM(aLat, aLon, bLat, bLon) {
    const dy = (bLat - aLat) * M_PER_DEG;
    const dx = (bLon - aLon) * M_PER_DEG * Math.cos(((aLat + bLat) / 2) * RAD);
    return { d: Math.hypot(dx, dy), bearing: (Math.atan2(dx, dy) / RAD + 360) % 360 };
  }
  function newRace() {
    race.cps = [];
    let lat = plane.lat, lon = plane.lon, hdg = plane.heading;
    for (let i = 0; i < 8; i++) {
      hdg = (hdg + (Math.random() * 120 - 60) + 360) % 360;
      const dist = 700 + Math.random() * 900;
      lat += (dist * Math.cos(hdg * RAD)) / M_PER_DEG;
      lon += (dist * Math.sin(hdg * RAD)) / (M_PER_DEG * Math.cos(lat * RAD));
      race.cps.push({ lat, lon });
    }
    race.idx = 0;
    race.startTime = performance.now();
    race.elapsed = 0;
    showCheckpoint();
  }
  function showCheckpoint() {
    race.marker?.remove();
    const cp = race.cps[race.idx];
    if (!cp) return;
    const el = document.createElement("div");
    el.className = "beacon";
    el.innerHTML = '<div class="beam"></div><div class="ring"></div>';
    race.marker = new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat([cp.lon, cp.lat]).addTo(map);
    $("rIdx").textContent = race.idx + 1;
    $("rTotal").textContent = race.cps.length;
  }
  function fmtTime(ms) {
    const s = ms / 1000;
    return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
  }
  function raceTick() {
    const cp = race.cps[race.idx];
    if (!cp) return;
    race.elapsed = performance.now() - race.startTime;
    $("rTime").textContent = fmtTime(race.elapsed);
    const { d, bearing } = distanceM(plane.lat, plane.lon, cp.lat, cp.lon);
    const rel = ((bearing - plane.heading + 540) % 360) - 180;
    $("tArrow").style.transform = `rotate(${rel.toFixed(0)}deg)`;
    $("tText").textContent = d > 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`;
    if (d < 120 && plane.alt - ground < 600) {
      race.idx++;
      toast(race.idx < race.cps.length ? `✓ Checkpoint ${race.idx}` : "");
      if (race.idx >= race.cps.length) finishRace(); else showCheckpoint();
    }
  }
  function finishRace() {
    race.marker?.remove(); race.marker = null;
    state = "finished";
    const key = `earthflight-best-${start.name}`;
    const best = store.get(key);
    const isBest = !best || race.elapsed < best;
    if (isBest) store.set(key, race.elapsed);
    $("finishTime").textContent = fmtTime(race.elapsed);
    $("finishText").textContent = isBest ? `New best time for ${start.name}!` : `Best for ${start.name}: ${fmtTime(best)}`;
    $("finish").hidden = false;
  }

  let toastTimer = null;
  function toast(text) {
    if (!text) return;
    const t = $("toast");
    t.textContent = text; t.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.style.display = "none"), 1600);
  }

  // ---------- HUD ----------
  const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  let placeLabel = "";
  let lastLookup = 0;
  async function lookupPlace() {
    lastLookup = performance.now();
    try {
      const r = await api(`/api/reverse?lat=${plane.lat.toFixed(4)}&lon=${plane.lon.toFixed(4)}&zoom=${travel === "walk" ? 16 : 12}`);
      const main = travel === "walk" ? (r.name || r.town || r.region) : (r.town || r.name || r.region);
      placeLabel = [main || (r.country ? "" : "Over the ocean"), r.country].filter(Boolean).join(", ");
      $("placeName").textContent = main || r.country || "Over the ocean";
      $("placeSub").textContent = [r.town !== main ? r.town : null, r.region, r.country].filter((x) => x && x !== main).join(", ") || " ";
    } catch { /* keep the old name */ }
  }
  function hud() {
    $("hdg").textContent = `${DIRS[Math.round(plane.heading / 45) % 8]} ${String(Math.round(plane.heading) % 360).padStart(3, "0")}°`;
    $("gSpeed").textContent = `${Math.round(plane.speed * 3.6)} km/h`;
    $("gAlt").textContent = `${Math.round(plane.alt).toLocaleString()} m`;
    const agl = Math.round(plane.alt - ground);
    $("gAgl").textContent = travel === "walk" ? (swimming ? "Swimming" : agl > 1.5 ? `${agl} m` : "On foot") : `${agl.toLocaleString()} m`;
    $("gAgl").classList.toggle("warn", travel === "plane" && agl < 40);
    const n = window.EarthFlight3D?.trafficCount?.() || 0;
    $("gTraffic").textContent = !$("trafficToggle").checked ? "off" : n ? `${n} nearby` : window.EarthFlight3D?.trafficFailed?.() ? "unavailable" : window.EarthFlight3D?.trafficChecked?.() ? "none nearby" : "searching…";
    if (performance.now() - lastLookup > (travel === "walk" ? 5000 : 7000)) lookupPlace();
  }

  // ---------- loop ----------
  let collideTimer = 0, scanTimer = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (t - lastFrame) / 1000 || 0);
    lastFrame = t;
    if (state !== "flying") return;
    const input = readInput();
    if (travel === "plane") stepPlane(dt, input);
    else if (travel === "walk") stepWalk(dt, input);
    else stepCam(dt, input);
    ground = groundAt(plane.lon, plane.lat);
    scanTimer += dt;
    if (scanTimer > 0.4) { scanTimer = 0; scanBuildings(); }
    if (travel === "plane") {
      if (plane.alt < ground + 2) return crash(ground <= 1 ? "water" : "ground");
      collideTimer += dt;
      if (collideTimer > 0.1) {
        collideTimer = 0;
        if (hitBuilding() !== null) return crash("building");
        const E = window.EarthFlight3D;
        const landmark = E?.hitLandmark(plane.lon, plane.lat, plane.alt);
        if (landmark) return crash("landmark", landmark);
        if (E?.hitTree(plane.lon, plane.lat, plane.alt)) return crash("tree");
        const other = E?.hitTraffic?.(plane.lon, plane.lat, plane.alt);
        if (other) return crash("plane", other);
        if (plane.alt - ground > 60) lastSafe = { lat: plane.lat, lon: plane.lon, alt: plane.alt, heading: plane.heading };
      }
    }
    updateCamera();
    hud();
    if (mode === "race" && travel === "plane") raceTick();
  }
  requestAnimationFrame(frame);

  // ---------- screens ----------
  function hideScreens() { for (const id of ["menu", "pause", "crash", "finish"]) $(id).hidden = true; document.body.classList.remove("inmenu"); }
  function takeOff() {
    hideScreens();
    placePlane(start);
    if (travel === "cam") plane.alt = groundAt(start.lon, start.lat) + 120;
    lastSafe = null;
    buildings.clear();
    window.EarthFlight3D?.resetTrees();
    camMode = 0; $("plane").style.opacity = 1;
    $("plane").style.visibility = travel === "plane" ? "" : "hidden"; // (hidden= doesn't work on <svg>)
    document.body.dataset.travel = travel;
    $("pauseBtn").style.display = "block";
    const racing = mode === "race" && travel === "plane";
    document.body.classList.toggle("racing", racing);
    $("race").style.display = racing ? "block" : "none";
    $("target").style.display = racing ? "block" : "none";
    const best = store.get(`earthflight-best-${start.name}`);
    $("rBest").textContent = best ? `Best ${fmtTime(best)}` : "";
    race.marker?.remove(); race.marker = null;
    if (racing) newRace();
    $("help").innerHTML = travel === "plane" ? HELP.plane : travel === "walk" ? HELP.walk : HELP.cam;
    $("boostBtn").textContent = travel === "walk" ? "RUN" : travel === "cam" ? "FAST" : "BOOST";
    $("brakeBtn").textContent = travel === "walk" ? "JUMP" : "SLOW";
    $("lookHint").hidden = travel === "plane" || matchMedia("(pointer: coarse)").matches;
    lookupPlace();
    state = "flying";
    toast(racing ? "Fly through the yellow beacons!" : travel === "walk" ? `You're on foot in ${start.name}` : travel === "cam" ? "Free camera: fly anywhere" : `Welcome to ${start.name}`);
  }
  const HELP = {
    plane: "<kbd>←</kbd><kbd>→</kbd> turn · <kbd>↑</kbd><kbd>↓</kbd> climb / dive · <kbd>Shift</kbd> boost · <kbd>Space</kbd> slow · <kbd>C</kbd> camera · <kbd>Esc</kbd> pause",
    walk: "Click to look with the mouse · <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk · <kbd>Shift</kbd> run · <kbd>Space</kbd> jump · <kbd>Esc</kbd> pause",
    cam: "Click to look with the mouse · <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> move · <kbd>E</kbd>/<kbd>Q</kbd> up / down · <kbd>Shift</kbd> fast · <kbd>Esc</kbd> pause",
  };
  function togglePause() {
    if (state === "flying") { state = "paused"; $("pause").hidden = false; document.exitPointerLock?.(); }
    else if (state === "paused") { state = "flying"; $("pause").hidden = true; lastFrame = performance.now(); if (mode === "race") race.startTime = performance.now() - race.elapsed; }
  }
  function toMenu() {
    hideScreens();
    state = "menu";
    document.exitPointerLock?.();
    race.marker?.remove(); race.marker = null;
    $("pauseBtn").style.display = "none";
    $("race").style.display = "none"; $("target").style.display = "none";
    $("lookHint").hidden = true;
    $("menu").hidden = false;
    document.body.classList.add("inmenu");
    preview();
  }
  $("takeoff").onclick = takeOff;
  $("pauseBtn").onclick = togglePause;
  $("resume").onclick = togglePause;
  for (const id of ["toMenu1", "toMenu2", "toMenu3"]) $(id).onclick = toMenu;
  $("respawn").onclick = () => {
    hideScreens();
    const p = lastSafe || { lat: start.lat, lon: start.lon, heading: start.heading, alt: null };
    placePlane({ ...p, alt: Math.max(p.alt ?? 0, groundAt(p.lon, p.lat) + 200) });
    state = "flying";
    lastFrame = performance.now();
    if (mode === "race") race.startTime = performance.now() - race.elapsed;
  };
  $("again").onclick = () => { mode = "race"; pressGroup("modeRow", "data-mode", "race"); takeOff(); };
  $("freeFly").onclick = () => {
    mode = "free"; pressGroup("modeRow", "data-mode", "free");
    hideScreens();
    $("race").style.display = "none"; $("target").style.display = "none";
    document.body.classList.remove("racing");
    state = "flying"; lastFrame = performance.now();
  };

  renderPlaces();
  window.earthFlight = { map, plane, race, hitBuilding, buildings, cleanTerrarium, state: () => state, travel: () => travel }; // handy for debugging
})();
