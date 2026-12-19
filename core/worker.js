/* Runs the slow parts of the Swish model off the page: the four-run late-order breakdown and crew sizing.
   The page sends kitchen sites, the street-to-kitchen map and the inputs; this answers with small results. */
importScripts('swish-model.js');
const M = self.SwishModel;
let g = null, gridP = null, loading = null;
async function grid(url, P) {
  // one load shared by every message that arrives while the file is still coming in
  if (!loading) loading = fetch(url).then(r => r.json()).then(j => { g = M.loadGrid(j); });
  await loading;
  const key = JSON.stringify([P.hourW, P.workW, P.radiusKm]);
  if (gridP !== key) { M.calibrate(g, P); gridP = key; }
  return g;
}
const mine = (own, id) => new Map(own.filter(([, v]) => v === id));
self.onmessage = async e => {
  const m = e.data;
  try {
    const G = await grid(m.gridUrl, m.P);
    const own = new Map(m.own);
    let out;
    if (m.type === 'causes') {
      if (m.crew) {
        // per kitchen with its own crew, weighted by orders
        const parts = m.crew.map(c => { const K = m.sites.find(s => s.id === c.id); const r = M.causes(G, [K], mine(m.own, c.id), { ...m.P, slots: c.slots, roster: c.roster }, m.mod); return { r, n: K.orders || 1 }; });
        const N = parts.reduce((s, x) => s + x.n, 0) || 1;
        out = {}; for (const k of ['kitchen', 'riders', 'rain', 'distance', 'total']) out[k] = parts.reduce((s, x) => s + x.r[k] * x.n, 0) / N;
      } else { const r = M.causes(G, m.sites, own, m.P, m.mod); out = { kitchen: r.kitchen, riders: r.riders, rain: r.rain, distance: r.distance, total: r.total }; }
    } else if (m.type === 'size') {
      out = M.sizeCrew(G, m.sites, own, m.P);
    }
    self.postMessage({ id: m.id, ok: true, out });
  } catch (err) { self.postMessage({ id: m.id, ok: false, err: String(err && err.message || err) }); }
};
