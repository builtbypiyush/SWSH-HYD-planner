// Placement audit: are kitchens sitting on the dense streets they serve?
// node test/placement.js "circle:Madhapur" [radiusKm]
const M = require('../core/swish-model.js'), fs = require('fs');
const g = M.loadGrid(JSON.parse(fs.readFileSync(__dirname + '/../data/grid.json')));
const sel = (process.argv[2] || 'circle:Madhapur').split(','), R = +(process.argv[3] || 2);
const P = M.merge(M.DEFAULTS, { radiusKm: R }); M.calibrate(g, P);
const inM = c => sel.some(a => a.startsWith('circle:') ? c.circle === a.slice(7) : c.area === a);
const mk = M.market(g, inM, P);
const w = c => M.cellDayW(g, c, P) * g.k800 * P.level;
function audit(sites, label) {
  const own = M.assign(g, sites, mk, P);
  const cells = mk.filter(c => w(c) > 0), W = cells.map(w), tot = W.reduce((a, b) => a + b, 0);
  const cut = W.slice().sort((a, b) => b - a)[Math.floor(cells.length * 0.1)];
  let wd = 0, served = 0, hotFar = [], hotN = 0;
  cells.forEach((c, i) => {
    const kid = own.get(c.i); const K = kid && sites.find(s => s.id === kid);
    if (K) { wd += W[i] * M.roadKm(g, g.cells[K.cell], c); served += W[i]; }
    if (W[i] >= cut) { hotN++; const d = Math.min(...sites.map(s => M.km(s.lat, s.lon, c.lat, c.lon))); if (d > 1) hotFar.push([c.micro || c.area, d.toFixed(2), Math.round(W[i])]); }
  });
  const kit = sites.map(s => { const mine = cells.filter(c => own.get(c.i) === s.id); const o = mine.reduce((a, c) => a + w(c), 0); const ow = mine.reduce((a, c) => a + w(c) * M.roadKm(g, g.cells[s.cell], c), 0) / (o || 1); const here = w(g.cells[s.cell]); return `${s.id} ${Math.round(o)}/day ${ow.toFixed(2)}km own-hex ${Math.round(here)}`; });
  console.log(`\n${label}: ${sites.length} kitchens, served ${Math.round(served)}/${Math.round(tot)} a day, order-weighted road km ${(wd / served).toFixed(2)}, hot hexes >1 km from a kitchen ${hotFar.length}/${hotN}`);
  console.log('  ' + kit.join('\n  '));
  if (hotFar.length) console.log('  far hot hexes:', hotFar.slice(0, 8).map(x => x.join(' ')).join(' | '));
  return { own, wd: wd / served, served, hot: hotFar.length };
}
module.exports = { g, P, mk, audit };
if (require.main === module) {
  let t = Date.now(); const s = M.placeKitchens(g, mk, { ...P, refine: false }); audit(s, 'greedy only');
  t = Date.now(); const r = M.placeKitchens(g, mk, P); console.log('place+refine+fill ms', Date.now() - t); audit(r, 'refined + fill');
}
