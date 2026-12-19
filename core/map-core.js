/* Hyderabad base map engine (port of the Bengaluru engine in BLR-geodb), shared by every screen built on the base layer.
   Vector only (no tiles): city mask, corporations, wards, zones, PINs, micro-areas, areas, roads on canvas,
   collision-checked labels, point lookup and search. Colours come from Sandbar CSS variables, read at
   draw time, so light and dark themes both work.
   BLRMap.create({el, base, layers, onPick, onReady, onProgress}) -> api */
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Resolve a CSS custom property to a real colour (custom properties come back unresolved, e.g. "light-dark(a,b)").
  let probe = null;
  const cssv = k => {
    if (!probe) { probe = document.createElement('span'); probe.style.display = 'none'; document.body.appendChild(probe); }
    probe.style.color = ''; probe.style.color = `var(${k})`; return getComputedStyle(probe).color;
  };
  const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; };
  const mx = lon => (lon + 180) / 360;
  const my = lat => { const s = Math.sin(lat * Math.PI / 180); return .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const SANS = '"Host Grotesk", ui-sans-serif, system-ui, sans-serif';

  // Map palette from Sandbar tokens. Roads stay warm neutral: the teal accent is kept for what matters.
  function pal() {
    const d = isDark(), v = cssv;
    return {
      d, page: v('--surface-page'), card: v('--surface-card'), sunken: v('--surface-sunken'), out: v('--map-out'),
      ink: v('--ink-primary'), ink2: v('--ink-secondary'), ink3: v('--ink-tertiary'), ink4: v('--ink-quaternary'),
      bSub: v('--border-subtle'), bMod: v('--border-moderate'), bInt: v('--border-intense'),
      brand: v('--brand-primary'), brandHover: v('--brand-hover'), brandSubtle: v('--brand-subtle'), brandOn: v('--brand-on-subtle'),
      water: d ? '#1b2a2c' : '#dde9ec', waterLine: d ? '#2c4447' : '#bcd3d8', waterInk: d ? '#8fb7bd' : '#4f7177',
      park: d ? '#1c2219' : '#e6ecdf', parkLine: d ? '#2c3627' : '#cbd8c0', parkInk: d ? '#97ad8b' : '#5b6e52',
      halo: d ? 'rgba(13,13,12,.92)' : 'rgba(251,251,249,.94)',
      road: d ? { case: ['#0d0d0c', '#0d0d0c', '#0d0d0c', '#0d0d0c', '#0d0d0c', '#0d0d0c', '#0d0d0c', '#0d0d0c'], fill: ['#5a5244', '#514a3e', '#454139', '#3a3935', '#353431', '#2c2c2a', '#2a2a28', '#2c2c2a'] }
               : { case: ['#cdbd9b', '#d3c4a5', '#dcd0b6', '#d6d5d0', '#dcdcd9', '#e3e2de', '#e3e2de', '#e3e2de'], fill: ['#f0e4c8', '#f3e9d2', '#f7f0df', '#ffffff', '#ffffff', '#ffffff', '#fdfdfc', '#ffffff'] },
    };
  }

  const CanvasLayer = L.Layer.extend({
    initialize(pane, draw) { this._pane = pane; this._draw = draw; },
    onAdd(m) { this._c = L.DomUtil.create('canvas', 'leaflet-zoom-hide'); m.getPane(this._pane).appendChild(this._c); m.on('moveend zoomend resize', this.redraw, this); this.redraw(); },
    onRemove(m) { this._c.remove(); m.off('moveend zoomend resize', this.redraw, this); },
    redraw() {
      const m = this._map; if (!m) return; const s = m.getSize(), r = window.devicePixelRatio || 1, c = this._c;
      c.width = s.x * r; c.height = s.y * r; c.style.width = s.x + 'px'; c.style.height = s.y + 'px';
      L.DomUtil.setPosition(c, m.containerPointToLayerPoint([0, 0]));
      const ctx = c.getContext('2d'); ctx.setTransform(r, 0, 0, r, 0, 0);
      const z = m.getZoom(), S = 256 * 2 ** z, o = m.getPixelOrigin(), tl = m.containerPointToLayerPoint([0, 0]);
      this._draw(ctx, { z, S, ox: o.x + tl.x, oy: o.y + tl.y, w: s.x, h: s.y, b: m.getBounds() });
    },
  });

  // point-in-polygon helpers
  function inRing(x, y, r) { let ins = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins; } return ins; }
  function inGeom(x, y, g) { const ps = g.type === 'Polygon' ? [g.coordinates] : g.coordinates; for (const p of ps) { if (inRing(x, y, p[0]) && !p.slice(1).some(h => inRing(x, y, h))) return true; } return false; }
  function bboxes(fc) { for (const f of fc.features) { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; const g = f.geometry, ps = g.type === 'Polygon' ? [g.coordinates] : g.coordinates; for (const p of ps) for (const [x, y] of p[0]) { if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y; } f.bb = [a, b, c, d]; } }
  const hitIn = (fc, lon, lat) => fc.features.find(f => lon >= f.bb[0] && lon <= f.bb[2] && lat >= f.bb[1] && lat <= f.bb[3] && inGeom(lon, lat, f.geometry));
  const km = (a, b, c, d) => { const p = Math.PI / 180, x = (d - b) * p * Math.cos((a + c) / 2 * p), y = (c - a) * p; return Math.hypot(x, y) * 6371; };
  // Anchor areas for the zoomed-out city. t1 = shown from the widest zoom (12 names spread across the city); the rest join at zoom 12.
  const ANCHORS = [
    ['Kukatpally', 17.49308, 78.40544, 1], ['Secunderabad', 17.43372, 78.50068, 1], ['Malkajgiri', 17.45118, 78.5369, 1], ['Uppal', 17.40251, 78.56126, 1],
    ['LB Nagar', 17.35016, 78.55109, 1], ['Falaknuma', 17.33365, 78.46775, 1], ['Mehdipatnam', 17.39426, 78.43425, 1], ['Gachibowli', 17.44362, 78.35196, 1],
    ['Banjara Hills', 17.41775, 78.4399, 1], ['Miyapur', 17.49816, 78.35676, 1], ['Rajendra Nagar', 17.32003, 78.40201, 1], ['Alwal', 17.50223, 78.50886, 1],
    ['Madhapur', 17.44089, 78.39163], ['HITEC City', 17.45081, 78.38345], ['Jubilee Hills', 17.43084, 78.41029], ['Ameerpet', 17.4375, 78.44825],
    ['Begumpet', 17.44619, 78.46302], ['Dilsukh Nagar', 17.36887, 78.52562], ['Kondapur', 17.45879, 78.37306], ['Manikonda', 17.40371, 78.37661],
    ['Kapra', 17.48464, 78.56101], ['Nizampet', 17.5154, 78.38172], ['Hayathnagar', 17.32811, 78.60454], ['Attapur', 17.36722, 78.43073],
    ['Tolichowki', 17.40029, 78.41181], ['Kokapet', 17.39486, 78.33652], ['Boduppal', 17.42008, 78.58278], ['Bachupally', 17.54105, 78.36355],
    ['Malakpet', 17.37367, 78.49965], ['Himayat Nagar', 17.40397, 78.48346], ['Financial District', 17.41298, 78.33863], ['Shamshabad', 17.26114, 78.39319],
    ['Ghatkesar', 17.45108, 78.6843], ['Chandanagar', 17.49361, 78.32464], ['Gajularamaram', 17.52718, 78.42001], ['Saroor Nagar', 17.3564, 78.53189],
  ].map(([n, lat, lon, t1]) => ({ n, lat, lon, t1: !!t1 }));
  const KIND = { lake: 'Lake', pond: 'Pond', water: 'Water', park: 'Park', garden: 'Garden', golf: 'Golf course', reserve: 'Reserve forest' };
  const norm = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

  const DEFAULT_LAYERS = {
    micro: { label: 'Colonies, phases and micro-areas', on: true }, areas: { label: 'Area outlines', on: true },
    corp: { label: 'Corporation boundaries', on: true }, wards: { label: 'Ward boundaries', on: false }, zones: { label: 'Zone boundaries', on: false }, circles: { label: 'Circle boundaries', on: false },
    pins: { label: 'PIN boundaries', on: false }, roads: { label: 'Roads', on: true }, minor: { label: 'Residential streets (zoom in)', on: true },
    places: { label: 'Place names', on: true }, wardnames: { label: 'Ward names (zoom in)', on: false },
    water: { label: 'Lakes, ponds and parks', on: true }, com: { label: 'Apartment complexes and gated layouts (zoom in)', on: true },
    lm: { label: 'Landmarks', on: true },
  };
  const FILES = ['city_outline', 'corporations', 'zones', 'circles', 'wards', 'pincodes', 'roads_arterial', 'roads_tertiary', 'places', 'labels', 'micro', 'areas', 'micro_labels', 'green_blue', 'communities', 'roads_corridor', 'coverage'];

  function create(opt) {
    const base = opt.base || 'data/', lay = JSON.parse(JSON.stringify(DEFAULT_LAYERS));
    for (const [k, v] of Object.entries(opt.layers || {})) lay[k] = { ...(lay[k] || {}), ...v };
    const map = L.map(opt.el, { preferCanvas: true, zoomControl: true, minZoom: 10, maxZoom: 18, maxBounds: [[16.85, 77.85], [17.95, 79.1]] }).setView([17.41, 78.45], 11);
    map.attributionControl.setPrefix('').addAttribution('© OpenStreetMap contributors · Hyderabad Urban Observatory · Telangana lake FTL survey · India Post');
    L.control.scale({ imperial: false }).addTo(map);
    for (const [n, z] of [['mask', 300], ['fills', 320], ['hex', 330], ['roads', 350], ['lines', 420], ['store', 455], ['hl', 460], ['labels', 620]]) map.createPane(n).style.zIndex = z;
    for (const n of ['roads', 'labels', 'mask']) map.getPane(n).style.pointerEvents = 'none';

    const D = {}, ROADS = { arterial: [], tertiary: [], minor: new Map(), corr: [] }, LBL = {};
    let minorMeta = null, roadLabels = [], L_ = {}, roadLayer, labelLayer, extraLabels = [];

    function prepRoads(recs, names, minor) {
      return recs.map(r => { const f = minor ? r[2] : r[4], n = f.length / 2, u = new Float64Array(f.length); let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
        for (let i = 0; i < n; i++) { const la = f[2 * i], lo = f[2 * i + 1]; u[2 * i] = mx(lo); u[2 * i + 1] = my(la); if (la < a) a = la; if (la > c) c = la; if (lo < b) b = lo; if (lo > d) d = lo; }
        return { c: r[0], link: minor ? 0 : r[1], name: names[minor ? r[1] : r[2]], u, bb: [a, b, c, d] }; });
    }
    const W = { 0: [2, 2.5, 3.5, 5, 7, 9, 12, 14, 18], 1: [1.6, 2, 3, 4.5, 6, 8, 11, 13, 16], 2: [1.2, 1.6, 2.4, 3.6, 5, 7, 9, 12, 15], 3: [.8, 1.2, 1.8, 2.8, 4, 5.5, 7.5, 10, 13],
      4: [0, 0, .8, 1.4, 2.2, 3.4, 5, 7, 9], 5: [0, 0, 0, 0, .6, 1.2, 2.4, 4, 6], 6: [0, 0, 0, 0, .5, 1, 2, 3.4, 5], 7: [0, 0, 0, 0, .6, 1.2, 2.4, 4, 6] };
    function ensureMinor(b) {
      if (!minorMeta) return; const { origin: [la0, lo0], cell } = minorMeta;
      const i0 = Math.floor((b.getSouth() - la0) / cell), i1 = Math.floor((b.getNorth() - la0) / cell), j0 = Math.floor((b.getWest() - lo0) / cell), j1 = Math.floor((b.getEast() - lo0) / cell);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = `${i}_${j}`; if (!(k in minorMeta.tiles) || ROADS.minor.has(k)) continue;
        ROADS.minor.set(k, null); fetch(`${base}minor/${k}.json`).then(r => r.json()).then(t => { ROADS.minor.set(k, prepRoads(t.roads, t.names, true)); roadLayer.redraw(); labelLayer.redraw(); }).catch(() => ROADS.minor.delete(k)); }
    }
    function drawRoads(ctx, v) {
      const { z, S, ox, oy, b } = v, zi = Math.max(0, Math.min(8, z - 10)), st = pal().road;
      const sets = [ROADS.arterial]; if (z >= 12) sets.push(ROADS.tertiary);
      if (z >= 15 && lay.minor.on) { ensureMinor(b); for (const t of ROADS.minor.values()) if (t) sets.push(t); sets.push(ROADS.corr); }
      const n = b.getNorth(), s = b.getSouth(), e = b.getEast(), w = b.getWest(), vis = [];
      for (const set of sets) for (const r of set) { const q = r.bb; if (q[0] > n || q[2] < s || q[1] > e || q[3] < w) continue; vis.push(r); }
      vis.sort((p, q) => q.c - p.c); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const path = r => { const u = r.u; ctx.beginPath(); ctx.moveTo(u[0] * S - ox, u[1] * S - oy); for (let i = 2; i < u.length; i += 2) ctx.lineTo(u[i] * S - ox, u[i + 1] * S - oy); };
      for (const pass of [0, 1]) for (const r of vis) { let wd = W[r.c][zi] * (r.link ? .7 : 1); if (!wd) continue;
        if (pass === 0) { if (z < 13 && r.c >= 4) continue; wd += z >= 14 ? 2 : 1.2; ctx.strokeStyle = st.case[r.c]; } else ctx.strokeStyle = st.fill[r.c];
        ctx.lineWidth = wd; path(r); ctx.stroke(); }
      roadLabels = z >= 15 ? vis.filter(r => r.name && r.c <= 5) : [];
    }
    function drawLabels(ctx, v) {
      const { z, S, ox, oy, w, h } = v, P = pal(), boxes = [];
      const fits = (x, y, tw, th) => { const bx = [x - tw / 2 - 3, y - th / 2 - 2, x + tw / 2 + 3, y + th / 2 + 2]; if (bx[2] < 0 || bx[0] > w || bx[3] < 0 || bx[1] > h) return false;
        for (const q of boxes) if (bx[0] < q[2] && bx[2] > q[0] && bx[1] < q[3] && bx[3] > q[1]) return false; boxes.push(bx); return true; };
      const put = (t, lat, lon, font, col, size, ls = '0px', gap = 0) => { const x = mx(lon) * S - ox, y = my(lat) * S - oy; if (x < -200 || x > w + 200 || y < -50 || y > h + 50) return; ctx.font = font; ctx.letterSpacing = ls; const tw = ctx.measureText(t).width;
        if (!fits(x, y, tw + gap * 2, size + gap)) { ctx.letterSpacing = '0px'; return; } ctx.lineWidth = 3; ctx.strokeStyle = P.halo; ctx.strokeText(t, x, y); ctx.fillStyle = col; ctx.fillText(t, x, y); ctx.letterSpacing = '0px'; };
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      for (const e of extraLabels) put(e.t, e.lat, e.lon, e.font || `500 13px ${SANS}`, e.col || P.ink, e.size || 13);
      // Place names in three tiers, so the zoomed-out city stays quiet:
      // zoom 11 and out: 12 anchor areas only; zoom 12: 28 well-known areas; zoom 13: every area; zoom 14 and in: micro-areas.
      // Area names are small caps-style (uppercase, tracked, secondary ink); micro-areas stay in mixed case.
      const cap = (t, la, lo, px, col, gap) => put(t.toUpperCase(), la, lo, `500 ${px}px ${SANS}`, col, px, '0.08em', gap);
      if (lay.places.on && z <= 12) { for (const a of ANCHORS) if (z >= 12 || a.t1) cap(a.n, a.lat, a.lon, a.t1 ? (z >= 12 ? 12 : 11.5) : 11, a.t1 ? P.ink2 : P.ink3, z >= 12 ? 16 : 10); }
      if (lay.micro.on && z >= 13) for (const [id, name, short, area, pl, named, la, lo] of LBL.micro) if (pl) put(z >= 15 ? name : short, la, lo, `500 12px ${SANS}`, P.d ? P.brand : P.brandHover, 12);
      if (z === 13 && lay.places.on) {
        if (lay.areas.on) for (const [a, pl, la, lo] of LBL.areas) cap(a, la, lo, 10.5, P.ink2, 26);
        else for (const p of LBL.places) if (p.r <= 2 && inCov(p.lat, p.lon)) cap(p.n, p.lat, p.lon, 10.5, P.ink2, 26);
      }
      if (z >= 14 && lay.micro.on) for (const [id, name, short, area, pl, named, la, lo] of LBL.micro) { if (pl || (!named && z < 15)) continue; put(name, la, lo, named ? `400 12px ${SANS}` : `italic 400 11px ${SANS}`, named ? P.ink2 : P.ink3, 12); }
      if (z >= 14 && !lay.micro.on && lay.places.on) for (const p of LBL.places) { if (p.r > (z >= 15 ? 4 : 3)) continue; put(p.n, p.lat, p.lon, `400 12px ${SANS}`, P.ink2, 12); }
      if (lay.water.on && z >= 13) for (const p of LBL.gb) { const wet = p.k === 'lake' || p.k === 'pond' || p.k === 'water'; if (z < (p.ha >= 8 ? 13 : wet ? 15 : 16)) continue; put(p.n, p.lp[0], p.lp[1], `italic 400 11px ${SANS}`, wet ? P.waterInk : P.parkInk, 11); }
      if (lay.com.on && z >= 16) for (const p of LBL.com) if (p.lp) put(p.n, p.lp[0], p.lp[1], `400 11px ${SANS}`, P.ink2, 11);
      if (lay.lm.on && z >= 15) for (const p of LBL.lm) { if (p.c === 'lake') continue; put(p.n, p.lat, p.lon, `italic 400 11px ${SANS}`, p.c === 'lake' ? P.brandOn : P.ink3, 11); }
      if (lay.pins.on && z >= 12) for (const [pin, la, lo] of LBL.pins) put(pin, la, lo, `500 12px "IBM Plex Mono", ui-monospace, monospace`, P.ink2, 12);
      if (lay.wardnames.on && z >= 14) for (const [code, name, corp, la, lo] of LBL.wards) put(`${code} ${name}`, la, lo, `italic 400 11px ${SANS}`, P.ink3, 11);
      if (z >= 15) for (const r of roadLabels) { const u = r.u, k = (u.length / 2 | 0); if (k < 2) continue; const m = (k >> 1) * 2;
        const x = u[m] * S - ox, y = u[m + 1] * S - oy, x2 = u[Math.min(m + 2, u.length - 2)] * S - ox, y2 = u[Math.min(m + 3, u.length - 1)] * S - oy;
        if (x < 0 || x > w || y < 0 || y > h) continue; ctx.font = `400 10.5px ${SANS}`; const tw = ctx.measureText(r.name).width;
        let a = Math.atan2(y2 - y, x2 - x); if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
        if (!fits(x, y, Math.abs(Math.cos(a)) * tw + 12, Math.abs(Math.sin(a)) * tw + 12)) continue;
        ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.lineWidth = 3; ctx.strokeStyle = P.halo; ctx.strokeText(r.name, 0, 0); ctx.fillStyle = P.ink3; ctx.fillText(r.name, 0, 0); ctx.restore(); }
    }
    function styles() {
      const P = pal(), z = map.getZoom();
      return {
        mask: { fillColor: P.out },
        land: { stroke: false, fillColor: P.page, fillOpacity: 1 },
        corp: { pane: 'lines', color: P.ink3, weight: z >= 13 ? 1.8 : 1.2, opacity: .6, fill: false, interactive: false },
        ward: { pane: 'lines', color: P.bInt, weight: z >= 14 ? 1.2 : .7, opacity: .9, dashArray: '1 3', fill: true, fillOpacity: 0 },
        zone: { pane: 'lines', color: P.ink2, weight: 1.4, dashArray: '6 5', opacity: .6, fill: false },
        pin: { pane: 'lines', color: P.ink2, weight: 1.6, opacity: .8, dashArray: '2 4', fill: true, fillOpacity: 0 },
        micro: f => { const p = f.properties, pl = !!p.fam; return { pane: 'lines', stroke: pl || z >= 13, color: pl ? P.brand : P.bMod, weight: pl ? (z >= 14 ? 1.6 : 1) : (z >= 14 ? 1 : .7), opacity: p.named ? .95 : .6, dashArray: p.named ? null : '3 4',
          fill: true, fillColor: pl ? P.brandSubtle : P.sunken, fillOpacity: pl ? (P.d ? .22 : .42) : (p.named ? 0 : .45) }; },
        area: { pane: 'lines', color: P.bInt, weight: z >= 13 ? 1.4 : .9, opacity: 1, fill: false, interactive: false },
        gb: f => { const k = f.properties.k, wet = k === 'lake' || k === 'pond' || k === 'water'; return { pane: 'fills', stroke: true, weight: .7, color: wet ? P.waterLine : P.parkLine, opacity: 1, fillColor: wet ? P.water : P.park, fillOpacity: 1 }; },
        com: { pane: 'lines', color: P.ink3, weight: 1, opacity: .7, dashArray: '2 2', fill: false, interactive: false },
      };
    }

    function build() {
      const st = styles();
      const rings = (g => g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map(p => p[0]))(D.coverage.features[0].geometry);
      L_.mask = L.polygon([[[5, 65], [5, 95], [25, 95], [25, 65]], ...rings.map(r => r.map(([x, y]) => [y, x]))], { pane: 'mask', stroke: false, fillColor: st.mask.fillColor, fillOpacity: 1, interactive: false }).addTo(map);
      L_.land = L.geoJSON(D.coverage, { pane: 'mask', style: st.land, interactive: false }).addTo(map);
      L_.corp = L.geoJSON(D.corporations, { style: st.corp, interactive: false });
      L_.water = L.geoJSON(D.green_blue, { style: st.gb, interactive: false }); L_.com = L.geoJSON(D.communities, { style: st.com, interactive: false });
      L_.micro = L.geoJSON(D.micro, { style: st.micro, onEachFeature: (f, l) => l.bindTooltip(esc(f.properties.name), { sticky: true, direction: 'top', offset: [0, -8] }) });
      L_.areas = L.geoJSON(D.areas, { style: st.area, interactive: false });
      L_.wards = L.geoJSON(D.wards, { style: st.ward, onEachFeature: (f, l) => l.bindTooltip(`Ward ${esc(f.properties.code)} · ${esc(f.properties.name)}`, { sticky: true, direction: 'top', offset: [0, -8] }) });
      L_.zones = L.geoJSON(D.zones, { style: st.zone, interactive: false });
      L_.circles = L.geoJSON(D.circles, { style: st.zone, onEachFeature: (f, l) => l.bindTooltip(`Circle ${esc(f.properties.circle_no)} · ${esc(f.properties.circle)}`, { sticky: true, direction: 'top', offset: [0, -8] }) });
      L_.pins = L.geoJSON(D.pincodes, { style: st.pin, onEachFeature: (f, l) => l.bindTooltip(`${esc(f.properties.pin)} · ${esc(f.properties.office)}`, { sticky: true, direction: 'top', offset: [0, -8] }) });
      roadLayer = new CanvasLayer('roads', drawRoads); labelLayer = new CanvasLayer('labels', drawLabels).addTo(map);
      L_.roads = roadLayer; L_.hl = L.layerGroup().addTo(map);
      sync();
      map.fitBounds(L.geoJSON(D.city_outline).getBounds(), { padding: [10, 10] });
    }
    function sync() {
      const tog = (l, on) => { if (!l) return; on ? l.addTo(map) : map.removeLayer(l); };
      for (const k of ['water', 'micro', 'areas', 'corp', 'wards', 'zones', 'circles', 'pins', 'roads']) tog(L_[k], lay[k]?.on); tog(L_.com, lay.com.on && map.getZoom() >= 14);
      labelLayer.redraw(); if (lay.roads.on) roadLayer.redraw();
    }
    function restyle() {
      if (!L_.micro) return; const st = styles();
      L_.mask.setStyle({ fillColor: st.mask.fillColor }); L_.land.setStyle(st.land); L_.corp.setStyle(st.corp); L_.micro.setStyle(st.micro);
      L_.areas.setStyle(st.area); L_.water.setStyle(st.gb); L_.com.setStyle(st.com); L_.wards.setStyle(st.ward); L_.zones.setStyle(st.zone); L_.circles.setStyle(st.zone); L_.pins.setStyle(st.pin);
      roadLayer.redraw(); labelLayer.redraw(); api.onRestyle && api.onRestyle();
    }
    map.on('zoomend', () => { if (L_.com) (lay.com.on && map.getZoom() >= 14) ? L_.com.addTo(map) : map.removeLayer(L_.com); restyle(); });
    new MutationObserver(restyle).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', restyle);

    function inCov(lat, lon) { const f = D.coverage.features[0]; if (!f.bb) bboxes(D.coverage); return lon >= f.bb[0] && lon <= f.bb[2] && lat >= f.bb[1] && lat <= f.bb[3] && inGeom(lon, lat, f.geometry); }
    function where(lat, lon) {
      const w = hitIn(D.wards, lon, lat), p = hitIn(D.pincodes, lon, lat), z = hitIn(D.zones, lon, lat), ci = hitIn(D.circles, lon, lat), mc = hitIn(D.micro, lon, lat), gb = hitIn(D.green_blue, lon, lat), cm = hitIn(D.communities, lon, lat);
      let near = null, nd = 1e9; for (const pl of LBL.places) { if (pl.r > 3) continue; const dd = km(lat, lon, pl.lat, pl.lon); if (dd < nd) { nd = dd; near = pl; } }
      return { ward: w && w.properties, pin: p && p.properties, zone: z && z.properties, circle: ci && ci.properties, micro: mc && mc.properties, microF: mc, gb: gb && gb.properties, com: cm && cm.properties, wardF: w, near, nearKm: nd };
    }
    function highlight(lat, lon, feature) {
      const P = pal(); L_.hl.clearLayers();
      if (feature) L.geoJSON(feature, { pane: 'hl', style: { color: P.brand, weight: 2.5, fillColor: P.brand, fillOpacity: .08 }, interactive: false }).addTo(L_.hl);
      if (lat != null) L.circleMarker([lat, lon], { pane: 'hl', radius: 6.5, color: P.card || '#fff', weight: 2.5, fillColor: P.brand, fillOpacity: 1 }).addTo(L_.hl);
    }
    map.on('click', e => opt.onPick && opt.onPick(e.latlng.lat, e.latlng.lng, where(e.latlng.lat, e.latlng.lng)));

    // search index
    let IDX = [];
    function buildIndex() {
      for (const f of D.micro.features) { const m = f.properties; if (!m.named) continue; const l = LBL.micro.find(x => x[0] === m.id);
        IDX.push({ t: m.name, s: m.fam ? `${m.unit || 'Planned'} · ${m.area}` : `Micro-area · ${m.area}`, lat: l[6], lon: l[7], k: norm(m.name) + ' ' + norm(m.name.replace(' Layout', '')) + ' ' + norm(m.short + m.area) + ' ' + norm(m.area), micro: m.id }); }
      const kind = ['', 'Area', 'Area', 'Neighbourhood', 'Locality'], mn = new Set(IDX.map(x => x.k.split(' ')[0]));
      for (const p of LBL.places) if (!mn.has(norm(p.n))) IDX.push({ t: p.n, s: kind[p.r] || 'Place', lat: p.lat, lon: p.lon, k: norm(p.n), z: p.r <= 2 ? 14 : 15 });
      for (const [code, name, corp, la, lo] of LBL.wards) IDX.push({ t: name, s: `Ward ${code} · ${corp}`, lat: la, lon: lo, k: norm(name) + ' ' + norm(code), ward: code });
      for (const f of D.pincodes.features) { const pin = f.properties.pin, l = LBL.pins.find(x => x[0] === pin); IDX.push({ t: pin, s: f.properties.office, lat: l[1], lon: l[2], k: pin + ' ' + norm(f.properties.office), pin }); }
      for (const p of LBL.com) if (p.lp) IDX.push({ t: p.n, s: `Complex · ${p.in || p.area}`, lat: p.lp[0], lon: p.lp[1], k: norm(p.n), z: 16 });
      for (const p of LBL.gb) IDX.push({ t: p.n, s: KIND[p.k] || 'Open space', lat: p.lp[0], lon: p.lp[1], k: norm(p.n), z: p.ha >= 20 ? 14 : 16 });
    }
    function search(q) { const n = norm(q); if (n.length < 2) return []; return IDX.filter(x => x.k.includes(n)).sort((a, b) => (b.k.startsWith(n) - a.k.startsWith(n)) || a.t.length - b.t.length).slice(0, 8); }
    function go(x) {
      let f = null;
      if (x.pin) { f = D.pincodes.features.find(f => f.properties.pin === x.pin); map.fitBounds(L.geoJSON(f).getBounds(), { padding: [30, 30] }); }
      else if (x.micro) { f = D.micro.features.find(f => f.properties.id === x.micro); map.fitBounds(L.geoJSON(f).getBounds(), { padding: [40, 40], maxZoom: 16 }); }
      else if (x.ward) { f = D.wards.features.find(f => f.properties.code === x.ward); map.fitBounds(L.geoJSON(f).getBounds(), { padding: [30, 30] }); }
      else map.setView([x.lat, x.lon], x.z || 15);
      return f;
    }

    const api = { map, D, lay, L: L_, where, highlight, search, go, sync, restyle, pal, isDark, km, esc, hitIn, bboxes, mx, my, CanvasLayer,
      setExtraLabels(a) { extraLabels = a || []; labelLayer && labelLayer.redraw(); }, redrawLabels() { labelLayer && labelLayer.redraw(); } };

    (async () => {
      let bytes = 0;
      async function getJSON(name) {
        const r = await fetch(`${base}${name}.json`); if (!r.ok) throw new Error(name);
        const rd = r.body.getReader(), parts = [];
        for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); bytes += value.length; opt.onProgress && opt.onProgress(bytes); }
        return JSON.parse(new TextDecoder().decode(await new Blob(parts).arrayBuffer()));
      }
      try {
        const names = FILES.concat(opt.extraFiles || []), res = await Promise.all(names.map(getJSON)); names.forEach((f, i) => D[f] = res[i]);
        minorMeta = await (await fetch(`${base}minor/index.json`)).json();
        ROADS.arterial = prepRoads(D.roads_arterial.roads, D.roads_arterial.names, false);
        ROADS.tertiary = prepRoads(D.roads_tertiary.roads, D.roads_tertiary.names, false);
        for (const r of prepRoads(D.roads_corridor.roads, D.roads_corridor.names, false)) (r.c <= 3 ? ROADS.arterial : r.c === 4 ? ROADS.tertiary : ROADS.corr).push(r);
        Object.assign(LBL, { places: D.places.places, lm: D.places.landmarks, micro: D.micro_labels.micro, areas: D.micro_labels.areas, wards: D.labels.wards, pins: D.labels.pins, corps: D.labels.corps, gb: D.green_blue.features.filter(f => f.properties.n).map(f => f.properties), com: D.communities.features.map(f => f.properties) });
        for (const k of ['wards', 'pincodes', 'zones', 'circles', 'micro', 'green_blue', 'communities']) bboxes(D[k]);
        build(); buildIndex();
        opt.onReady && opt.onReady(api);
      } catch (err) { console.error(err); opt.onError && opt.onError(err); }
    })();
    return api;
  }
  window.BLRMap = { create, esc, isDark, color: cssv, KIND };
})();
