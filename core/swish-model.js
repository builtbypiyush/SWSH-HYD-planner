/* Swish micro-kitchen model: 10-minute cooked food from owned kitchens with a 1 km radius.
   Built for Hyderabad on HYD-geodb. Pure JavaScript, no dependencies, runs in the browser and in node.

   How an order runs, and where the minutes go
     accept -> each item queues at its station (hot line, fryer, cold, drinks), stations work in parallel
     -> pack at the pass -> hand over at the counter to a rider waiting at the kitchen
     -> ride by road (traffic by hour, two-wheeler) -> gate, lift, door -> rider rides back.
   One order per trip. Two orders ride together only when they go to the same building cluster and are
   packed within a minute of each other.
   The clock: 10 minutes is the promise, 15 minutes is the band Swish reports against (80%+ within 15).
   When the kitchen's expected time passes the throttle (15 minutes), the app stops taking orders from it.

   Sources: Swish (blog 10 Sep 2026: prep under 4 min, 80%+ under 15 min; 1 km radius, Sep 2026 release);
   Inc42 Aug 2024 (prep 4-5, pack 1-2, ride 4-5 min); TomTom Traffic Index 2025 Hyderabad (car speeds);
   Weather Spark rainy days. Everything not published is a labelled assumption in DEFAULTS. */
(function (root) {
  'use strict';

  const DEFAULTS = {
    open: 7, close: 26,               // 07:00 to 02:00 (ASSUMPTION; late-night service is FACT)
    // share of daily orders by hour, 07:00 ... 01:00. Snacking-led (PV's call, ASSUMPTION): breakfast 07-11 26%,
    // lunch 11-15 21%, eve snacks 15-19 26%, dinner 19-22 12%, late night 22-02 15%.
    // Swish's own blog says lunch and dinner now lead (Sep 2026); this shape deliberately differs
    hourW: [5, 8, 8, 5, 3, 7, 7, 4, 5, 7, 8, 6, 4, 4, 4, 4, 5, 4, 2],
    // share of each hour's orders that come from offices, colleges and shops rather than homes (ASSUMPTION)
    // offices eat breakfast at the desk and tech parks run US-shift nights, so they follow the same ranking as homes
    workW: [.2, .4, .5, .5, .45, .45, .45, .4, .45, .45, .45, .3, .1, .08, .08, .1, .1, .08, .06],
    weekend: false, weekendWork: 0.3,
    level: 0.7,                       // demand level: 1.0 = a mature kitchen in the densest disc does ~800 a day
    radiusKm: 2.0,                    // delivery radius, set on the page (1 to 3 km). Swish reports about 1 km (FACT); Bain describes kitchens every ~2 km
    calKm: 1.0,                       // demand is calibrated on a 1 km disc whatever the radius, so a wider radius adds streets, not orders per street
    kitchens: null,                   // null = place automatically
    minOrders: 300,                   // auto placement stops when the next kitchen would get fewer than this
    fillKm: 1.2,                      // open another kitchen for a 300+ order pocket sitting further than this by road
    kitchenCap: 1000,                 // a kitchen absorbs at most this many orders a day; the rest is left for a neighbour (mature kitchens do ~800, FACT)
    maxKitchens: 14,
    // order: items and which station each goes to (ASSUMPTION, menu of 250+ SKUs)
    items: [0.45, 0.35, 0.15, 0.05],  // P(1, 2, 3, 4 items)
    mix: { hot: .45, fry: .2, cold: .15, bev: .2 },
    slots: { hot: 3, fry: 2, cold: 1, bev: 2 },
    svc: { hot: [3.0, .35], fry: [2.6, .3], cold: [1.1, .3], bev: [1.3, .3] },   // median min, lognormal sigma
    accept: 0.3, pack: [0.8, .3], handover: 0.4, counterPer: 0.15,               // counter gets slower when crowded
    riders: 10, roster: null,         // flat riders at the kitchen, or riders by hour
    batch: { on: true, sameCellM: 250, withinMin: 1.0 },
    // traffic: car km/h by hour of day, TomTom 2025 Hyderabad (rush 17.2 am / 15.2 pm, off-peak 18.4); night ASSUMPTION
    carKmh: [24, 24, 24, 24, 24, 24, 21, 19, 17.2, 17.2, 17.2, 18.4, 18.4, 18.4, 18.4, 18.4, 18.4, 15.2, 15.2, 15.2, 15.2, 17, 21, 21],
    twoWheeler: 1.3,                  // ASSUMPTION: two-wheelers move 1.2 to 1.4x car speed in congestion
    rideSigma: 0.2, doorSigma: 0.4, away: { p: 0.02, min: 3 },
    noRoadM: 200,
    // rain: Hyderabad rainy days per month (Weather Spark; Nov to Apr under 2.5)
    rainDays: [0.6, 0.6, 1.0, 1.8, 4.2, 9.2, 12.3, 12.0, 9.9, 5.8, 1.5, 0.6],
    rainSpeed: { light: 0.93, moderate: 0.85, heavy: 0.75 }, rainDemand: 1.2,      // ASSUMPTION: rain lifts orders 20%
    month: 7,
    promise: 10, band: 15, throttle: 15,
    days: 30, seed: 20261219,
    // people
    riderDay: 900,                    // UNVERIFIED: one Swish rider interview, fixed Rs 900 a day
    shifts: [{ name: 'Breakfast and lunch', from: 7, to: 16 }, { name: 'Lunch and eve snacks', from: 12, to: 21 }, { name: 'Dinner and late', from: 18, to: 26 }],
    queueCap: 0.05, queueMin: 1.5,    // sizing stops when no hour has more than 5% of orders waiting 1.5+ min in a queue
    // central kitchen: cooks the bases (gravies, marinated proteins, doughs, sauces) and sends them to the
    // neighbourhood kitchens in chilled vans; the neighbourhood kitchen only finishes and assembles (centralized prep: FACT, Bain;
    // every number below is an ASSUMPTION until a Swish central kitchen is measured)
    central: null,                    // [{id, lat, lon, cell}], set by placeCentral or by hand
    ck: {
      deps: [5, 10, 16],              // van departures from the central kitchen, hour of day
      kgPerOrder: 0.35,               // prepped components per order
      buffer: 0.15,                   // stock sent above the window's forecast
      vanKg: 600, vanKmh: 1.0,        // chilled van payload, speed vs a car
      unloadMin: 12, windowMin: 150,  // unload at each kitchen; one van's run must finish inside this
      maxTransitMin: 75,              // chilled bases should reach the kitchen within this
      capKgDay: 8000,                 // what one central kitchen can cook a day
      vanDay: 2800, fuelKm: 12,       // Rs a van a day with driver, Rs a km
    },
  };

  // ---------- helpers ----------
  const rng = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const gauss = r => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const logn = (r, med, sig) => med * Math.exp(sig * gauss(r));
  const pois = (r, l) => { if (l > 30) return Math.max(0, Math.round(l + Math.sqrt(l) * gauss(r))); let k = 0, p = 1; const L = Math.exp(-l); do { k++; p *= r(); } while (p > L); return k - 1; };
  const km = (a, b, c, d) => Math.hypot((d - b) * Math.cos(a * Math.PI / 180) * 111.32, (c - a) * 111.32);
  const pct = (a, q) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const STN = ['hot', 'fry', 'cold', 'bev'];
  const merge = (a, b) => { const o = JSON.parse(JSON.stringify(a)); for (const k in b || {}) o[k] = (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k])) ? { ...o[k], ...b[k] } : b[k]; return o; };

  // ---------- grid ----------
  function loadGrid(G) {
    const cells = G.cells.map((c, i) => ({ i, lat: c[0], lon: c[1], home: c[2], work: c[3], doorH: c[4], doorW: c[5], snap: c[6], circ: c[7].map(v => v / 100), micro: c[8] >= 0 ? G.micros[c[8]] : '', area: c[9] >= 0 ? G.areas[c[9]] : '', bld: c[10], ward: c[12] >= 0 ? G.wards[c[12]] : '', circle: c[13] >= 0 ? G.circles[c[13]] : '' }));
    let H = 0, W = 0; for (const c of cells) { H += c.home; W += c.work; }
    return { cells, homeSum: H || 1, workSum: W || 1, micros: G.micros, areas: G.areas, wards: G.wards, circles: G.circles };
  }
  // daily weight of a cell for a given hour profile: per-m² intensity is the same citywide,
  // so a tech-park market comes out lunch-heavy and a residential one dinner-heavy
  function cellHourW(g, c, P, k) {
    const ws = P.workW[k] * (P.weekend ? P.weekendWork : 1);
    return c.home * (1 - ws) / g.homeSum + c.work * ws / g.workSum;
  }
  function cellDayW(g, c, P) { let s = 0; for (let k = 0; k < P.hourW.length; k++) s += P.hourW[k] * cellHourW(g, c, P, k); return s; }

  // orders a day per unit of weight: set so that a mature kitchen (level 1.0) on a busy 1 km disc does 800
  function calibrate(g, P) {
    const W = g.cells.map(c => cellDayW(g, c, P));
    const idx = g.cells.map((c, i) => i).filter(i => W[i] > 0);
    // bucket for speed
    const B = new Map(), key = (la, lo) => Math.round(la * 100) + ':' + Math.round(lo * 100);
    for (const i of idx) { const k = key(g.cells[i].lat, g.cells[i].lon); if (!B.has(k)) B.set(k, []); B.get(k).push(i); }
    const discs = [];
    for (const i of idx) {
      if (W[i] < 1e-7) continue;
      const c = g.cells[i], la = Math.round(c.lat * 100), lo = Math.round(c.lon * 100); let s = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const j of B.get((la + a) + ':' + (lo + b)) || []) if (km(c.lat, c.lon, g.cells[j].lat, g.cells[j].lon) <= (P.calKm || 1)) s += W[j];
      discs.push(s);
    }
    // a mature kitchen does ~800 a day on a busy disc: anchor on the 97th percentile disc, not the single densest,
    // so one office block does not set the scale for the whole city
    discs.sort((a, b) => a - b);
    const ref = discs[Math.floor(0.97 * (discs.length - 1))] || 1;
    g.k800 = 800 / ref; g.discMax = discs[discs.length - 1] * g.k800;
    return g.k800;
  }

  // ---------- road distance from a kitchen cell to a customer cell ----------
  function roadKm(g, from, to) {
    const d = km(from.lat, from.lon, to.lat, to.lon);
    if (d < 0.06) return 0.08 + (from.snap + to.snap) / 1000;
    const ang = (Math.atan2((to.lat - from.lat), (to.lon - from.lon) * Math.cos(from.lat * Math.PI / 180)) * 180 / Math.PI + 360) % 360;
    // the circuity sectors are measured from east, counter-clockwise, in 60° steps
    const s = Math.floor(ang / 60) % 6, back = (s + 3) % 6;
    const cf = Math.min(from.circ[s], (from.circ[s] + to.circ[back]) / 2 + 0.15);
    return d * cf + (from.snap + to.snap) / 1000;
  }
  function speedKmh(P, hod, rain) { return P.carKmh[hod % 24] * P.twoWheeler * (rain ? P.rainSpeed[rain] : 1); }

  // ---------- market and kitchens ----------
  function market(g, inArea, P) {
    if (!g.k800) calibrate(g, P);
    const m = g.cells.filter(inArea).filter(c => c.home + c.work > 0);
    return m;
  }
  function cover(g, site, cells, P) { return cells.filter(c => km(site.lat, site.lon, c.lat, c.lon) <= P.radiusKm && c.snap <= P.noRoadM); }
  function placeKitchens(g, mcells, P, fixedK) {
    if (!g.k800) calibrate(g, P);
    const W = new Map(mcells.map(c => [c.i, cellDayW(g, c, P) * g.k800 * P.level]));
    let cand = mcells.filter(c => c.snap <= 120);
    const left = new Map(W), sites = [];
    const K = fixedK || P.maxKitchens;
    for (let n = 0; n < K; n++) {
      let best = null, bv = 0;
      for (const c of cand) {
        let v = 0;
        for (const d of mcells) { const w = left.get(d.i); if (w && km(c.lat, c.lon, d.lat, d.lon) <= P.radiusKm && d.snap <= P.noRoadM) v += w; }
        if (v > bv) { bv = v; best = c; }
      }
      if (!best || (!fixedK && Math.min(bv, P.kitchenCap) < P.minOrders)) break;
      sites.push({ id: 'K' + (sites.length + 1), lat: best.lat, lon: best.lon, cell: best.i, orders: Math.min(bv, P.kitchenCap) });
      cand = cand.filter(c => km(c.lat, c.lon, best.lat, best.lon) > 0.5);   // two kitchens never share a street
      // the kitchen takes up to its cap; demand above that stays for a second kitchen next door
      const keep = bv > P.kitchenCap ? 1 - P.kitchenCap / bv : 0;
      for (const d of mcells) if (left.has(d.i) && km(best.lat, best.lon, d.lat, d.lon) <= P.radiusKm) { if (keep > 0.05) left.set(d.i, left.get(d.i) * keep); else left.delete(d.i); }
    }
    if (P.refine === false) return sites;
    refineKitchens(g, sites, mcells, P);
    // fill: a dense pocket stuck far from its kitchen gets its own kitchen when 300+ orders a day would sit
    // within 1 km of it instead of 1.2+ km by road. Skipped when the kitchen count is fixed by hand.
    if (!fixedK) {
      const live = mcells.filter(c => c.snap <= P.noRoadM && W.get(c.i) > 0);
      for (let n = sites.length; n < P.maxKitchens; n++) {
        const own = assign(g, sites, mcells, P);
        const far = live.map(c => { const K = sites.find(x => x.id === own.get(c.i)); return [c, K ? roadKm(g, g.cells[K.cell], c) : Infinity]; }).filter(([, d]) => d > P.fillKm);
        if (!far.length) break;
        let best = null, bv = 0;
        for (const c of mcells) {
          if (c.snap > 120 || sites.some(o => km(o.lat, o.lon, c.lat, c.lon) <= 0.5)) continue;
          let v = 0; for (const [x] of far) if (km(c.lat, c.lon, x.lat, x.lon) <= 1) v += W.get(x.i);
          if (v > bv) { bv = v; best = c; }
        }
        if (!best || bv < P.minOrders) break;
        sites.push({ id: 'K' + (sites.length + 1), lat: best.lat, lon: best.lon, cell: best.i, orders: bv });
        refineKitchens(g, sites, mcells, P);
      }
    }
    return sites;
  }
  // The greedy pass decides how many kitchens and roughly where. Counting orders inside a disc does not care
  // where in the disc the kitchen sits, so at 2 km it can land in a gap between two clusters. This pass moves
  // each kitchen, within 1.5 km, to the street that minimises order-weighted road km to the streets it serves,
  // counting an order that falls out of reach as a heavy penalty and an unserved street it picks up as a gain.
  function refineKitchens(g, sites, mcells, P) {
    const W = new Map(mcells.map(c => [c.i, cellDayW(g, c, P) * g.k800 * P.level]));
    const cand = mcells.filter(c => c.snap <= 120);
    const pen = 3 * P.radiusKm;                      // km-equivalent cost of an order nobody can serve
    const live = mcells.filter(c => c.snap <= P.noRoadM && W.get(c.i) > 0);
    for (let it = 0; it < 8; it++) {
      const own = assign(g, sites, mcells, P);
      const load = new Map(sites.map(x => [x.id, 0])); for (const [ci, id] of own) load.set(id, load.get(id) + W.get(ci));
      const unserved = live.filter(c => !own.has(c.i));
      let moved = false;
      sites.forEach((K, j) => {
        const A = live.filter(c => own.get(c.i) === K.id);
        const U = unserved.filter(c => km(K.lat, K.lon, c.lat, c.lon) <= P.radiusKm + 1.5);
        const room = Math.max(0, P.kitchenCap - load.get(K.id));
        const others = sites.filter((_, k) => k !== j);
        const cost = c => {
          let v = 0; const at = g.cells[c.i];
          for (const x of A) v += W.get(x.i) * (km(c.lat, c.lon, x.lat, x.lon) <= P.radiusKm ? roadKm(g, at, x) : pen);
          let gain = 0, gw = 0;
          for (const x of U) if (km(c.lat, c.lon, x.lat, x.lon) <= P.radiusKm) { gain += W.get(x.i) * (pen - roadKm(g, at, x)); gw += W.get(x.i); }
          return v - (gw > room && gw > 0 ? gain * room / gw : gain);
        };
        const here = cost(g.cells[K.cell]);
        let best = null, bv = here;
        for (const c of cand) {
          if (km(c.lat, c.lon, K.lat, K.lon) > 1.5 || others.some(o => km(o.lat, o.lon, c.lat, c.lon) <= 0.5)) continue;
          const v = cost(c); if (v < bv) { bv = v; best = c; }
        }
        if (best && bv < here * 0.99 - 1) { sites[j] = { ...K, lat: best.lat, lon: best.lon, cell: best.i }; moved = true; }
      });
      if (!moved) break;
    }
    const own = assign(g, sites, mcells, P);
    for (const K of sites) K.orders = 0;
    for (const [ci, id] of own) { const K = sites.find(x => x.id === id); if (K) K.orders += W.get(ci); }
    return sites;
  }
  // each customer cell goes to its nearest kitchen in range, unless that kitchen is already full and
  // another one in range has room: busy streets between two kitchens get split between them
  function assign(g, sites, mcells, P) {
    const own = new Map(), load = new Map(sites.map(s => [s.id, 0]));
    const w = c => cellDayW(g, c, P) * (g.k800 || 1) * P.level;
    const list = mcells.filter(c => c.snap <= P.noRoadM).map(c => ({ c, w: w(c), ks: sites.map(s => [s, km(s.lat, s.lon, c.lat, c.lon)]).filter(x => x[1] <= P.radiusKm).sort((a, b) => a[1] - b[1]) }))
      .filter(x => x.ks.length).sort((a, b) => b.w - a.w);
    for (const x of list) {
      const pick = x.ks.find(([s]) => load.get(s.id) + x.w <= P.kitchenCap) || x.ks.slice().sort((a, b) => load.get(a[0].id) - load.get(b[0].id))[0];
      own.set(x.c.i, pick[0].id); load.set(pick[0].id, load.get(pick[0].id) + x.w);
    }
    return own;
  }


  // ---------- central kitchen ----------
  // expected orders by hour for each kitchen, from the streets it serves (no rain, no stress)
  function siteHours(g, sites, own, P) {
    const H = P.hourW.length, out = {};
    for (const K of sites) out[K.id] = new Array(H).fill(0);
    for (const [ci, kid] of own) { const e = out[kid]; if (!e) continue; const c = g.cells[ci]; for (let k = 0; k < H; k++) e[k] += P.hourW[k] * cellHourW(g, c, P, k) * g.k800 * P.level; }
    return out;
  }
  const vanMin = (g, a, b, P, hod) => roadKm(g, a, b) / (P.carKmh[Math.floor(hod) % 24] * P.ck.vanKmh) * 60;
  // central kitchens go where the van-km to the neighbourhood kitchens, weighted by their orders, is lowest
  function placeCentral(g, sites, P, n, sh) {
    n = Math.max(1, Math.min(n || 1, sites.length || 1));
    if (!sites.length) return [];
    const w = s => (sh && sh[s.id] ? sh[s.id].reduce((a, b) => a + b, 0) : s.orders) || 1;
    const la = sites.map(s => s.lat), lo = sites.map(s => s.lon);
    const box = [Math.min(...la) - 0.03, Math.max(...la) + 0.03, Math.min(...lo) - 0.03, Math.max(...lo) + 0.03];
    // on a road, and in a low-density block: floor area per cell is the rent proxy, so the central kitchen
    // lands on the fringe or in a light-industrial patch, not on the high street
    if (g.rentCut == null) { const fa = g.cells.map(c => c.home + c.work).filter(v => v > 0).sort((a, b) => a - b); g.rentCut = fa[Math.floor(0.35 * fa.length)] || 0; }
    let cand = g.cells.filter(c => c.snap <= 60 && c.home + c.work <= g.rentCut && c.lat >= box[0] && c.lat <= box[1] && c.lon >= box[2] && c.lon <= box[3]);
    if (!cand.length) cand = g.cells.filter(c => c.snap <= 60 && c.lat >= box[0] && c.lat <= box[1] && c.lon >= box[2] && c.lon <= box[3]);
    const best1 = grp => { let b = null, bv = Infinity; for (const c of cand) { let v = 0; for (const s of grp) v += w(s) * roadKm(g, c, g.cells[s.cell]); if (v < bv) { bv = v; b = c; } } return b; };
    // k-medians: start spread out, then alternate assign and re-solve
    let ctr = [g.cells[sites.slice().sort((a, b) => w(b) - w(a))[0].cell]];
    while (ctr.length < n) { let b = null, bd = -1; for (const s of sites) { const d = Math.min(...ctr.map(c => km(c.lat, c.lon, s.lat, s.lon))); if (d > bd) { bd = d; b = s; } } ctr.push(g.cells[b.cell]); }
    for (let it = 0; it < (n === 1 ? 1 : 5); it++) {
      const grp = ctr.map(() => []);
      for (const s of sites) { let bj = 0, bd = Infinity; ctr.forEach((c, j) => { const d = roadKm(g, c, g.cells[s.cell]); if (d < bd) { bd = d; bj = j; } }); grp[bj].push(s); }
      ctr = ctr.map((c, j) => grp[j].length ? best1(grp[j]) : c);
    }
    return ctr.map((c, j) => ({ id: 'CK' + (j + 1), lat: c.lat, lon: c.lon, cell: c.i }));
  }
  // van plan: each departure loads the next window's forecast plus buffer for every kitchen, vans run
  // nearest-next from the central kitchen, a van takes stops until it is full or its run would overrun
  function supplyPlan(g, sites, own, P0) {
    const P = merge(DEFAULTS, P0 || {}), C = P.central || [], ck = P.ck;
    if (!C.length || !sites.length) return null;
    const sh = siteHours(g, sites, own, P), H = P.hourW.length;
    const home = {}; for (const s of sites) { let bj = 0, bd = Infinity; C.forEach((c, j) => { const d = roadKm(g, g.cells[c.cell], g.cells[s.cell]); if (d < bd) { bd = d; bj = j; } }); home[s.id] = bj; }
    const deps = ck.deps.slice().sort((a, b) => a - b);
    // window j runs from the open (or this van's arrival) to the next van's arrival; the last runs to close
    const win = deps.map((d, j) => [j === 0 ? P.open : Math.max(P.open, d + 1), j < deps.length - 1 ? Math.max(P.open, deps[j + 1] + 1) : P.close]);
    const fc = (id, j) => { const [a, b] = win[j]; let s = 0; for (let k = 0; k < H; k++) { const h = P.open + k; s += sh[id][k] * Math.max(0, Math.min(h + 1, b) - Math.max(h, a)); } return s; };
    const runs = [], arr = {}, load = {};
    for (const s of sites) { arr[s.id] = []; load[s.id] = []; }
    let kmDay = 0, vansMax = 0, maxTransit = 0; const far = new Set();
    deps.forEach((dep, j) => {
      const vans = [];
      C.forEach((c, cj) => {
        let left = sites.filter(s => home[s.id] === cj);
        const ckc = g.cells[c.cell];
        while (left.length) {
          let at = ckc, t = 0, kg = 0, km0 = 0; const stops = [];
          while (left.length) {
            let b = null, bd = Infinity; for (const s of left) { const d = roadKm(g, at, g.cells[s.cell]); if (d < bd) { bd = d; b = s; } }
            const units = fc(b.id, j) * (1 + ck.buffer), need = units * ck.kgPerOrder;
            const drive = vanMin(g, at, g.cells[b.cell], P, dep + t / 60), back = vanMin(g, g.cells[b.cell], ckc, P, dep + (t + drive) / 60);
            if (stops.length && (kg + need > ck.vanKg || t + drive + ck.unloadMin + back > ck.windowMin || t + drive > ck.maxTransitMin)) break;
            t += drive; stops.push({ id: b.id, arr: dep + t / 60, kg: need, units }); t += ck.unloadMin; kg += need; km0 += bd;
            arr[b.id][j] = dep + (t - ck.unloadMin) / 60; load[b.id][j] = units;
            maxTransit = Math.max(maxTransit, t - ck.unloadMin); if (t - ck.unloadMin > ck.maxTransitMin) far.add(b.id);
            at = g.cells[b.cell]; left = left.filter(s => s !== b);
          }
          const ret = roadKm(g, at, ckc); km0 += ret; t += vanMin(g, at, ckc, P, dep + t / 60);
          vans.push({ ck: c.id, stops, kg, km: km0, min: t });
        }
      });
      kmDay += vans.reduce((a, v) => a + v.km, 0); vansMax = Math.max(vansMax, vans.length);
      runs.push({ dep, win: win[j], vans });
    });
    const ordersDay = sites.reduce((a, s) => a + sh[s.id].reduce((x, y) => x + y, 0), 0);
    const cks = C.map((c, cj) => { const ss = sites.filter(s => home[s.id] === cj), kg = ss.reduce((a, s) => a + load[s.id].reduce((x, y) => x + (y || 0), 0), 0) * ck.kgPerOrder; return { ...c, sats: ss.map(s => s.id), kgDay: kg, util: kg / ck.capKgDay }; });
    const costDay = vansMax * ck.vanDay + kmDay * ck.fuelKm;
    return { runs, arr, load, cks, vans: vansMax, kmDay, costDay, perOrder: costDay / Math.max(1, ordersDay), ordersDay, maxTransit, far: [...far], win };
  }

  // ---------- one kitchen, one day ----------
  function simDay(g, K, kc, P, r, day, rainHours, mod, sup) {
    const H = P.hourW.length, out = [];
    const site = g.cells[K.cell];
    const hw = []; for (let k = 0; k < H; k++) { let s = 0; for (const c of kc) s += cellHourW(g, c, P, k); hw.push(s); }
    // orders by hour, then by cell
    const orders = [];
    for (let k = 0; k < H; k++) {
      const hod = (P.open + k) % 24, rain = rainHours[k];
      let lam = P.hourW[k] * hw[k] * g.k800 * P.level * (rain ? P.rainDemand : 1) * (mod.demandX || 1) * ((mod.spike && mod.spike.from <= P.open + k && P.open + k < mod.spike.to) ? mod.spike.x : 1)
        * ((mod.lunchX && k >= 4 && k <= 7) ? mod.lunchX : 1);
      const n = pois(r, lam);
      if (!n) continue;
      const cw = kc.map(c => cellHourW(g, c, P, k)), tot = cw.reduce((a, b) => a + b, 0) || 1;
      const ws = P.workW[k] * (P.weekend ? P.weekendWork : 1);
      for (let j = 0; j < n; j++) {
        let x = r() * tot, ci = 0; while (ci < kc.length - 1 && (x -= cw[ci]) > 0) ci++;
        const c = kc[ci];
        const work = r() < (c.work * ws / g.workSum) / ((c.home * (1 - ws) / g.homeSum + c.work * ws / g.workSum) || 1);
        const t = (k + r()) * 60;
        let ni = 1, u = r(), acc = 0; for (let q = 0; q < P.items.length; q++) { acc += P.items[q]; if (u <= acc) { ni = q + 1; break; } }
        const it = []; for (let q = 0; q < ni; q++) { let v = r(), s = 'hot'; for (const st of STN) { v -= P.mix[st]; if (v <= 0) { s = st; break; } } it.push(s); }
        orders.push({ t, k, hod, rain, c, work, it });
      }
    }
    orders.sort((a, b) => a.t - b.t);
    // stations: free times per slot
    const slots = {}; for (const s of STN) slots[s] = new Array(Math.max(0, (P.slots[s] || 0) - (mod.slotOut && mod.slotOut[s] || 0))).fill(0);
    const inf = mod.inf || {};
    const slow = mod.slowX || 1;
    // throttle: expected wait from station backlog plus the ride; above the throttle the kitchen hides
    // stock of prepped bases from the central kitchen: each van drop adds its load; an order with
    // nothing left to finish is sold out (the app greys the dish out, the order is never placed)
    let stock = 0, nx = 0; const drops = [];
    if (sup) sup.arr.forEach((a, j) => { if (a == null) return; let t = (a - P.open) * 60; if (mod.ckLate && mod.ckLate.run === j) t += mod.ckLate.min; drops.push([t, sup.load[j] || 0]); });
    drops.sort((a, b) => a[0] - b[0]);
    for (const o of orders) {
      if (sup) {
        while (nx < drops.length && drops[nx][0] <= o.t) stock += drops[nx++][1];
        if (stock < 1) { o.lost = true; o.soldOut = true; continue; }
        stock -= 1;
      }
      let ready = 0;
      const start0 = o.t + P.accept;
      const ends = [];
      for (const s of o.it) {
        const sv = logn(r, P.svc[s][0] * slow, P.svc[s][1]);
        if (inf.stations || !slots[s].length) { ends.push({ s, e: start0 + sv, wait: 0, sv, slot: -1 }); continue; }
        let bi = 0; for (let q = 1; q < slots[s].length; q++) if (slots[s][q] < slots[s][bi]) bi = q;
        const st = Math.max(start0, slots[s][bi]);
        ends.push({ s, e: st + sv, wait: st - start0, sv, slot: bi });
      }
      const rk = roadKm(g, site, o.c);
      const rideM = rk / speedKmh(P, o.hod, inf.rain ? 0 : o.rain) * 60;
      o.rk = rk; o.rideMed = rideM;
      const expKitchen = Math.max(...ends.map(x => x.e)) - o.t + P.pack[0] + P.handover;
      o.lost = P.throttle && !inf.throttle && (expKitchen + rideM + (o.work ? o.c.doorW : o.c.doorH)) > P.throttle;
      if (o.lost) continue;
      for (const x of ends) if (x.slot >= 0) slots[x.s][x.slot] = x.e;
      ready = Math.max(...ends.map(x => x.e));
      o.stWait = Math.max(...ends.map(x => x.wait));
      o.prep = Math.max(...ends.map(x => x.sv));
      o.packed = ready + logn(r, P.pack[0] * slow, P.pack[1]);
    }
    const live = orders.filter(o => !o.lost).sort((a, b) => a.packed - b.packed);
    // riders: each has a time when they are back at the kitchen
    const riderAt = []; const R = h => {
      const base = P.roster ? P.roster[Math.max(0, Math.min(P.roster.length - 1, h))] : P.riders;
      return inf.riders ? 999 : Math.max(0, Math.round(base * (1 - (mod.ridersOut || 0))));
    };
    const pool = []; // {free}
    let waitingAtCounter = 0;
    for (let n = 0; n < live.length; n++) {
      const o = live[n]; if (o.done) continue;
      const k = Math.min(P.hourW.length - 1, Math.floor(o.packed / 60));
      const want = R(k);
      while (pool.length < want) pool.push({ free: k * 60 });
      // riders beyond this hour's roster go off shift once back
      const avail = pool.slice(0, Math.max(1, want));
      let bi = 0; for (let q = 1; q < avail.length; q++) if (avail[q].free < avail[bi].free) bi = q;
      if (!want) { o.lost = true; continue; }
      const rider = avail[bi];
      // counter congestion: packed orders waiting for a rider slow the handover
      waitingAtCounter = live.slice(n, n + 6).filter(x => !x.done && x.packed <= o.packed + 0.5).length;
      const hand = P.handover + P.counterPer * Math.max(0, waitingAtCounter - 2);
      let depart = Math.max(o.packed + hand, rider.free);
      // with riders backed up the app would have shown the kitchen as busy: the order is never placed
      if (P.throttle && !inf.throttle && depart - o.t + o.rideMed + (o.work ? o.c.doorW : o.c.doorH) > P.throttle + 3) { o.lost = true; o.done = true; continue; }
      // pair with the next packed order for the same building cluster
      let pair = null;
      if (P.batch.on) for (let q = n + 1; q < Math.min(live.length, n + 5); q++) {
        const p = live[q]; if (p.done || p.packed > o.packed + P.batch.withinMin) continue;
        if (km(o.c.lat, o.c.lon, p.c.lat, p.c.lon) * 1000 <= P.batch.sameCellM) { pair = p; break; }
      }
      if (pair) depart = Math.max(depart, pair.packed + hand);
      const sp = speedKmh(P, o.hod, inf.rain ? 0 : o.rain);
      const ride = o.rk / sp * 60 * Math.exp(P.rideSigma * gauss(r)) * slow;
      const door = logn(r, (o.work ? o.c.doorW : o.c.doorH), P.doorSigma) * slow + (r() < P.away.p ? P.away.min : 0);
      o.riderWait = depart - o.packed - hand; o.hand = hand; o.ride = ride; o.door = door;
      o.del = depart + ride + door; o.T = o.del - o.t; o.done = true;
      let back = o.del + ride * 0.9;
      if (pair) {
        const hop = Math.max(0.6, km(o.c.lat, o.c.lon, pair.c.lat, pair.c.lon) * 1.4 / sp * 60);
        const d2 = logn(r, (pair.work ? pair.c.doorW : pair.c.doorH), P.doorSigma) * slow;
        pair.riderWait = depart - pair.packed - hand; pair.hand = hand; pair.ride = ride + hop; pair.door = d2;
        pair.del = o.del + hop + d2; pair.T = pair.del - pair.t; pair.done = true; pair.batched = o.batched = true;
        back = pair.del + ride;
      }
      rider.free = back;
    }
    for (const o of orders) out.push(o);
    return out;
  }

  function rainPlan(r, P, rainAll) {
    const H = P.hourW.length, out = new Array(H).fill(0);
    if (rainAll === 'dry') return out;
    if (rainAll) { for (let k = 0; k < H; k++) if (!rainAll.from || (P.open + k >= rainAll.from && P.open + k < rainAll.to)) out[k] = rainAll.kind || 'heavy'; return out; }
    const p = P.rainDays[(P.month - 1) % 12] / 30;
    if (r() >= p) return out;
    // Hyderabad monsoon rain comes mostly as afternoon and evening spells
    const start = Math.max(0, Math.min(H - 1, Math.round(7 + 8 * r()))), len = 1 + Math.floor(r() * 4);
    const u = r(), kind = u < 0.5 ? 'light' : u < 0.85 ? 'moderate' : 'heavy';
    for (let k = start; k < Math.min(H, start + len); k++) out[k] = kind;
    return out;
  }

  // ---------- full run ----------
  function run(g, sites, own, P0, mod) {
    const P = merge(DEFAULTS, P0 || {}); mod = mod || {};
    const r = rng(P.seed);
    const byK = new Map(sites.map(s => [s.id, []]));
    for (const [ci, kid] of own) byK.get(kid) && byK.get(kid).push(g.cells[ci]);
    const all = [], perK = {};
    // a plan made for the whole network can be passed in, so per-kitchen runs keep the shared van schedule
    const plan = P.plan || (P.central && P.central.length ? supplyPlan(g, sites, own, P) : null);
    for (let d = 0; d < P.days; d++) {
      const rp = rainPlan(r, P, mod.rainAll);
      for (const K of sites) {
        const kc = byK.get(K.id); if (!kc || !kc.length) continue;
        const res = simDay(g, K, kc, P, r, d, rp, mod, plan && !(mod.inf && mod.inf.stock) ? { arr: plan.arr[K.id] || [], load: plan.load[K.id] || [] } : null);
        for (const o of res) { o.kid = K.id; o.day = d; }
        (perK[K.id] = perK[K.id] || []).push(...res);
        all.push(...res);
      }
    }
    const out = summarise(all, perK, sites, P); out.plan = plan; return out;
  }
  function stats(list, P) {
    const live = list.filter(o => !o.lost && o.T != null), T = live.map(o => o.T);
    return {
      n: list.length, live: live.length, lost: list.length ? 1 - live.length / list.length : 0,
      soldOut: list.length ? list.filter(o => o.soldOut).length / list.length : 0,
      on10: live.length ? live.filter(o => o.T <= P.promise).length / live.length : null,
      on15: live.length ? live.filter(o => o.T <= P.band).length / live.length : null,
      med: pct(T, .5), p90: pct(T, .9),
      batched: live.length ? live.filter(o => o.batched).length / live.length : 0,
      parts: live.length ? { stWait: avg(live, 'stWait'), prep: avg(live, 'prep'), pack: P.pack[0], hand: avg(live, 'hand'), riderWait: avg(live, 'riderWait'), ride: avg(live, 'ride'), door: avg(live, 'door') } : null,
    };
  }
  const avg = (a, k) => a.reduce((s, o) => s + (o[k] || 0), 0) / (a.length || 1);
  function summarise(all, perK, sites, P) {
    const H = P.hourW.length, days = P.days;
    const hours = [];
    for (let k = 0; k < H; k++) { const s = stats(all.filter(o => o.k === k), P); s.h = P.open + k; s.orders = s.n / days; hours.push(s); }
    const kit = sites.map(K => { const s = stats(perK[K.id] || [], P); s.id = K.id; s.ordersDay = s.n / days; return s; });
    const perCell = new Map();
    for (const o of all) { const e = perCell.get(o.c.i) || { n: 0, on10: 0, on15: 0, lost: 0, T: 0, live: 0 }; e.n++; if (o.lost) e.lost++; else { e.live++; e.T += o.T; if (o.T <= P.promise) e.on10++; if (o.T <= P.band) e.on15++; } perCell.set(o.c.i, e); }
    return { P, day: stats(all, P), hours, kit, perCell, ordersDay: all.length / days, all };
  }

  // late orders (past 10 min) put down to one cause, by peeling the queues off one at a time
  function causes(g, sites, own, P, mod) {
    mod = mod || {};
    const A = run(g, sites, own, P, mod),
      B = run(g, sites, own, P, { ...mod, inf: { stations: true, throttle: true } }),
      C = run(g, sites, own, P, { ...mod, inf: { stations: true, riders: true, throttle: true } }),
      D = run(g, sites, own, P, { ...mod, inf: { stations: true, riders: true, rain: true, throttle: true } });
    const late = x => 1 - x.day.on10;
    const AA = run(g, sites, own, P, { ...mod, inf: { throttle: true } });
    return { kitchen: Math.max(0, late(AA) - late(B)), riders: Math.max(0, late(B) - late(C)), rain: Math.max(0, late(C) - late(D)), distance: late(D), total: late(AA), A };
  }

  // ---------- crew sizing ----------
  function slotsFor(g, sites, own, P) {
    // stations: peak-hour item load per station, sized to 75% busy
    const out = {};
    let peak = 0; for (let k = 0; k < P.hourW.length; k++) if (P.hourW[k] > P.hourW[peak]) peak = k;
    const meanItems = P.items.reduce((s, p, i) => s + p * (i + 1), 0);
    for (const K of sites) {
      const perH = (K.orders || 500) * P.hourW[peak] / 100 * 1.25;
      const o = {};
      for (const s of STN) { const A = perH * meanItems * P.mix[s] * P.svc[s][0] * Math.exp(P.svc[s][1] ** 2 / 2) / 60; o[s] = Math.max(1, Math.ceil(A / 0.85)); }
      out[K.id] = o;
    }
    return out;
  }
  function ridersFormula(res, P, sites) {
    // riders per kitchen per hour: orders x round trip / 60, plus a 1.65 sqrt margin, less what pairing saves
    return sites.map(K => {
      const list = res.all.filter(o => o.kid === K.id && !o.lost && o.T != null);
      return P.hourW.map((_, k) => {
        const h = list.filter(o => o.k === k), lam = h.length / P.days;
        const cyc = h.length ? h.reduce((s, o) => s + (o.hand + o.ride * 1.9 + o.door), 0) / h.length : 10;
        return Math.max(1, Math.ceil((lam + 1.65 * Math.sqrt(lam)) * cyc / 60 * (1 - 0.5 * (h.filter(o => o.batched).length / (h.length || 1)))));
      });
    });
  }
  function sizeCrew(g, sites, own, P0) {
    const P = merge(DEFAULTS, P0 || {});
    const res0 = run(g, sites, own, { ...P, riders: 30, throttle: 0 });
    const kitchens = [];
    for (const K of sites) {
      const kc = new Map([...own].filter(([, v]) => v === K.id));
      const s = res0.kit.find(x => x.id === K.id); K.orders = s ? s.ordersDay : K.orders;
      const slots = slotsFor(g, [K], kc, P)[K.id];
      let roster = ridersFormula(res0, P, [K])[0];
      const cap = roster.map(x => x + 4);
      let Pk = { ...P, slots, roster, throttle: 0 };
      // add a rider or a station slot in the hour where most orders wait in a queue, until no hour
      // has more than 5% of orders waiting 1.5+ minutes for a station or a rider
      // fixes every hour that is over the cap in the same pass (riders by hour, one station slot per pass)
      // and sizes on a 20-day sample: same answer as 60 days to within a rider, about 8x faster
      Pk.days = Math.min(P.days, 20);
      for (let it = 0; it < 30; it++) {
        const a = run(g, [K], kc, Pk);
        const byH = a.hours.map(() => []), nH = a.hours.map(() => 0);
        for (const o of a.all) { if (o.lost || o.T == null) continue; nH[o.k]++; if (o.stWait + o.riderWait > P.queueMin) byH[o.k].push(o); }
        const over = byH.map((w, k) => ({ k, share: nH[k] ? w.length / nH[k] : 0, hs: w })).filter(q => q.share > P.queueCap);
        if (!over.length) break;
        let kitchenBound = [], moved = false;
        roster = roster.slice();
        for (const q of over) {
          const kit = q.hs.reduce((s, o) => s + o.stWait, 0), rid = q.hs.reduce((s, o) => s + o.riderWait, 0);
          if (rid >= kit && roster[q.k] < cap[q.k]) { roster[q.k]++; moved = true; } else kitchenBound.push(q);
        }
        if (kitchenBound.length) {
          const by = {}; for (const st of STN) by[st] = 0;
          for (const q of kitchenBound) for (const o of q.hs) for (const st of o.it) by[st] += o.stWait;
          const st = STN.slice().sort((x, y) => by[y] / Pk.slots[y] - by[x] / Pk.slots[x])[0];
          if (Pk.slots[st] < 8) { Pk = { ...Pk, slots: { ...Pk.slots, [st]: Pk.slots[st] + 1 } }; moved = true; }
        }
        Pk = { ...Pk, roster };
        if (!moved) break;
      }
      const mix = shiftsFor(roster, P);
      kitchens.push({ id: K.id, orders: K.orders, slots: Pk.slots, roster, mix, people: mix.reduce((a, b) => a + b, 0), payroll: Math.ceil(mix.reduce((a, b) => a + b, 0) * 7 / 6) });
    }
    return kitchens;
  }
  // fewest riders on three shifts that cover every hour
  function shiftsFor(roster, P) {
    const S = P.shifts, H = roster.length, need = roster.map(x => x);
    let best = null, bs = 1e9;
    const mx = Math.max(...need) + 1;
    for (let a = 0; a <= mx; a++) for (let b = 0; b <= mx; b++) for (let c = 0; c <= mx; c++) {
      if (a + b + c >= bs) continue;
      let ok = true;
      for (let k = 0; k < H && ok; k++) { const h = P.open + k; let have = 0; [a, b, c].forEach((n, j) => { if (h >= S[j].from && h < S[j].to) have += n; }); if (have < need[k]) ok = false; }
      if (ok) { bs = a + b + c; best = [a, b, c]; }
    }
    return best || [mx, mx, mx];
  }

  const API = { DEFAULTS, refineKitchens, placeCentral, supplyPlan, siteHours, loadGrid, calibrate, market, placeKitchens, assign, cover, run, causes, sizeCrew, shiftsFor, roadKm, speedKmh, km, merge, cellDayW, cellHourW, STN };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.SwishModel = API;
})(typeof self !== 'undefined' ? self : this);
