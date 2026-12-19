const M = require('../core/swish-model.js'), fs = require('fs');
const g = M.loadGrid(JSON.parse(fs.readFileSync(__dirname + '/../data/grid.json')));
const P = M.merge(M.DEFAULTS, {});
console.time('cal'); M.calibrate(g, P); console.timeEnd('cal');
const AREAS = (process.argv[2] || 'Madhapur,Kondapur,Gachibowli,HITEC City,Hafeezpet,Kothaguda,Hitech City').split(',');
const inA = AREAS[0].startsWith('circle:') ? (c => AREAS.some(a => c.circle === a.slice(7))) : (c => AREAS.some(a => c.area === a || c.micro.startsWith(a)));
const mk = M.market(g, inA, P);
console.log('market cells', mk.length);
console.time('place'); const sites = M.placeKitchens(g, mk, P); console.timeEnd('place');
console.log('kitchens', sites.map(s => s.id + ' ' + Math.round(s.orders) + ' ' + g.cells[s.cell].micro).join(' | '));
const own = M.assign(g, sites, mk, P);
console.time('run'); const R = M.run(g, sites, own, P); console.timeEnd('run');
const f = x => x == null ? '-' : (x * 100).toFixed(1) + '%';
console.log('orders/day', R.ordersDay.toFixed(0), 'on10', f(R.day.on10), 'on15', f(R.day.on15), 'med', R.day.med.toFixed(1), 'p90', R.day.p90.toFixed(1), 'lost', f(R.day.lost), 'batched', f(R.day.batched));
console.log('parts', Object.entries(R.day.parts).map(([k, v]) => k + ' ' + v.toFixed(2)).join(', '));
console.log('hours', R.hours.map(h => h.h % 24 + ':' + f(h.on10) + '/' + h.orders.toFixed(0)).join(' '));
for (const k of R.kit) console.log(' ', k.id, k.ordersDay.toFixed(0), f(k.on10), f(k.on15), k.med && k.med.toFixed(1));
if (process.argv[3] === 'size') {
  console.time('size'); const C = M.sizeCrew(g, sites, own, P); console.timeEnd('size');
  for (const c of C) console.log(c.id, Math.round(c.orders), JSON.stringify(c.slots), c.roster.join(' '), 'shifts', c.mix, 'people', c.people);
  const P2 = { ...P, rosterBy: null };
  for (const c of C) { const kc = new Map([...own].filter(([, v]) => v === c.id)); const K = sites.find(s => s.id === c.id);
    const r = M.run(g, [K], kc, { ...P, slots: c.slots, roster: c.roster }); console.log('  sized', c.id, f(r.day.on10), f(r.day.on15), r.day.med.toFixed(1), 'lost', f(r.day.lost)); }
}
if (process.argv[3] === 'causes') { const c = M.causes(g, sites, own, P); console.log('late past 10:', Object.entries(c).filter(([k]) => k !== 'A').map(([k, v]) => k + ' ' + f(v)).join(', ')); }
