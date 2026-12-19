"""Demand and access grid for the Swish Hyderabad planner.

One H3 resolution-9 cell (about 0.105 km²) per row, for every cell inside the city outline. Per cell:
  home_m2    residential floor area (footprint x levels): drives breakfast, dinner and late-night orders
  work_m2    office, college, hospital and shop floor area: drives lunch and afternoon snacks
  door_home  minutes from the gate to the customer for a home order (gated tower 2.4, low-rise 1.3, house 0.8)
  door_work  the same for an office order (tech-park gate and lobby 2.8, small office 1.2)
  circ       road circuity in 6 directions (road distance / straight distance), from Dijkstra on the full
             OSM road network out to 2 km. Lakes, rail lines and walled campuses show up as high values.
  snap       metres from the cell centre to the nearest road
  micro, area  micro-area and area names from HYD-geodb
Inputs: HYD-geodb build files (OSM 2026-12-18 buildings, roads, named polygons; micro-areas).
"""
import json, math, sys
import numpy as np, pandas as pd, geopandas as gpd, h3
from shapely.geometry import Polygon, Point
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree

G = sys.argv[1] if len(sys.argv) > 1 else '/home/claude/hyd-geodb/build'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'data'
UTM = 32644
city = gpd.read_file(f'{G}/city_clean.geojson').to_crs(4326).geometry.iloc[0]

# ---------- cells ----------
cells = sorted(h3.geo_to_cells(city.__geo_interface__, 9))
rows = []
for c in cells:
    la, lo = h3.cell_to_latlng(c)
    rows.append((c, la, lo, Polygon([(y, x) for x, y in h3.cell_to_boundary(c)])))
H = gpd.GeoDataFrame(rows, columns=['h3', 'lat', 'lon', 'geometry'], crs=4326)
print('cells', len(H))

# ---------- buildings ----------
B = gpd.read_parquet(f'{G}/osm_buildings.parquet')
B = B[B.within(city)].copy()
lu = gpd.read_parquet(f'{G}/osm_named.parquet')
lu = lu[lu.kind.isin(['commercial', 'retail', 'industrial', 'campus', 'military'])][['kind', 'geometry']]
gated = gpd.read_file(f'{G}/communities_raw.geojson')[['geometry']]
j = gpd.sjoin(B[['geometry']], lu, how='left', predicate='within')
j = j[~j.index.duplicated()]
B['lu'] = j['kind'].reindex(B.index).fillna('')
g2 = gpd.sjoin(B[['geometry']], gated, how='left', predicate='within')
B['gated'] = g2.index_right.groupby(level=0).first().reindex(B.index).notna()

HOME = {'apartments', 'residential', 'house', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'dormitory', 'hostel', 'villa'}
WORK = {'commercial': 1.0, 'office': 1.0, 'retail': 0.6, 'hotel': 0.6, 'hospital': 0.8, 'college': 0.9, 'university': 0.9,
        'school': 0.3, 'government': 0.6, 'industrial': 0.05, 'warehouse': 0.0, 'public': 0.4}
LV = {'house': 2, 'apartments': 6, 'residential': 3, 'commercial': 4, 'office': 6, 'retail': 2, 'hotel': 5, 'hospital': 4,
      'college': 3, 'university': 3, 'school': 2, 'industrial': 1.5, 'warehouse': 1}
def cls(r):
    t = r.btype
    if t in HOME:
        return 'home', 1.0
    if t in WORK:
        return 'work', WORK[t]
    if r.lu in ('commercial', 'retail', 'campus'):
        return 'work', 0.8
    if r.lu in ('industrial',):
        return 'work', 0.05      # factory floors rarely order 10-minute food
    if r.lu == 'military':
        return 'none', 0
    return 'home', 1.0          # untyped buildings outside commercial land are mostly homes
k = B.apply(cls, axis=1, result_type='expand'); B['use'], B['wt'] = k[0], k[1]
lv_def = B.btype.map(LV).fillna(2.0)
lv_def = np.where((B.btype == 'yes') & (B.m2 > 1500), 5.0, lv_def)
B['lv'] = B.levels.where(B.levels.between(1, 60), lv_def)
B['floor'] = B.m2 * B.lv * B.wt
tall = (B.lv >= 4) | (B.btype == 'apartments') | B.gated
B['door'] = np.where(B.use == 'home', np.where(tall, 2.4, np.where(B.btype == 'house', 0.8, 1.3)),
                     np.where(B.m2 * B.lv > 5000, 2.8, 1.2))
B['h3'] = [h3.latlng_to_cell(y, x, 9) for y, x in zip(B.lat, B.lon)]
agg = B[B.use != 'none'].groupby(['h3', 'use']).apply(lambda d: pd.Series({'m2': d.floor.sum(), 'door': np.average(d.door, weights=d.floor + 1)})).unstack()
H = H.set_index('h3')
for u in ('home', 'work'):
    H[f'{u}_m2'] = agg[('m2', u)].reindex(H.index).fillna(0).round(0) if ('m2', u) in agg.columns else 0
    H[f'door_{u}'] = agg[('door', u)].reindex(H.index).fillna(1.6 if u == 'home' else 2.5).round(2) if ('door', u) in agg.columns else 2.0
H['bld'] = B.groupby('h3').size().reindex(H.index).fillna(0).astype(int)
print('home floor km2', round(H.home_m2.sum() / 1e6, 1), '| work floor km2', round(H.work_m2.sum() / 1e6, 1))

# ---------- road graph and circuity ----------
R = gpd.read_parquet(f'{G}/roads_clean.parquet').to_crs(UTM)
R = R[R.intersects(gpd.GeoSeries([city], crs=4326).to_crs(UTM).iloc[0].buffer(2500))]
key, xs, ys, ea, eb, ew = {}, [], [], [], [], []
def nid(x, y):
    k = (round(x), round(y))
    if k not in key:
        key[k] = len(xs); xs.append(k[0]); ys.append(k[1])
    return key[k]
for geom in R.geometry:
    c = list(geom.coords)
    for (x1, y1), (x2, y2) in zip(c[:-1], c[1:]):
        a, b = nid(x1, y1), nid(x2, y2)
        if a != b:
            ea.append(a); eb.append(b); ew.append(math.hypot(x2 - x1, y2 - y1))
n = len(xs)
M = csr_matrix((ew + ew, (ea + eb, eb + ea)), shape=(n, n))
XY = np.c_[xs, ys]
tree = cKDTree(XY)
print('road nodes', n, 'edges', len(ew))
cu = gpd.GeoSeries(gpd.points_from_xy(H.lon, H.lat), crs=4326).to_crs(UTM)
cxy = np.c_[cu.x, cu.y]
snap_d, snap_i = tree.query(cxy)
H['snap'] = snap_d.round(0)
need = np.where((snap_d < 200) & ((H.home_m2 + H.work_m2).values >= 0))[0]
circ = np.full((len(H), 6), 1.35)
BATCH = 400
for s in range(0, len(need), BATCH):
    idx = need[s:s + BATCH]
    D = dijkstra(M, indices=snap_i[idx], limit=2000)
    for r, ci in enumerate(idx):
        reach = np.where(np.isfinite(D[r]))[0]
        if len(reach) < 10:
            continue
        dx = XY[reach, 0] - cxy[ci, 0]; dy = XY[reach, 1] - cxy[ci, 1]
        st = np.hypot(dx, dy)
        ok = st > 250
        if ok.sum() < 6:
            continue
        rat = (D[r][reach][ok] + snap_d[ci]) / st[ok]
        sec = ((np.degrees(np.arctan2(dy[ok], dx[ok])) + 360) % 360 // 60).astype(int)
        for k_ in range(6):
            v = rat[sec == k_]
            # a direction the network barely reaches within 2 km is a barrier
            circ[ci, k_] = float(np.clip(np.median(v), 1.0, 3.0)) if len(v) >= 3 else 3.0
    if s % 4000 == 0:
        print('  circuity', s, '/', len(need))
H[[f'c{k_}' for k_ in range(6)]] = circ.round(2)

# ---------- names ----------
m = gpd.read_file(f'{G}/micro_final.geojson')[['name', 'area', 'ward_name', 'geometry']]
pts = gpd.GeoDataFrame(geometry=gpd.points_from_xy(H.lon, H.lat), crs=4326, index=H.index)
jm = gpd.sjoin(pts, m, how='left', predicate='within')
jm = jm[~jm.index.duplicated()]
H['micro'] = jm['name'].reindex(H.index).fillna('')
H['area'] = jm['area'].reindex(H.index).fillna('')
W = gpd.read_file(f'{G}/wards_clean.geojson')[['name', 'circle', 'geometry']].rename(columns={'name': 'ward'})
jw = gpd.sjoin(pts, W, how='left', predicate='within'); jw = jw[~jw.index.duplicated()]
H['ward'] = jw['ward'].reindex(H.index).fillna(''); H['circle'] = jw['circle'].reindex(H.index).fillna('')
H.reset_index().drop(columns='geometry').to_parquet(f'{OUT}/grid.parquet')

# ---------- compact JSON for the page ----------
micros = sorted(set(H['micro']) - {''}); areas = sorted(set(H['area']) - {''})
wards = sorted(set(H['ward']) - {''}); circles = sorted(set(H['circle']) - {''})
mi = {v: i for i, v in enumerate(micros)}; ai = {v: i for i, v in enumerate(areas)}
wi = {v: i for i, v in enumerate(wards)}; ci_ = {v: i for i, v in enumerate(circles)}
cellsj = [[round(r.lat, 5), round(r.lon, 5), int(r.home_m2), int(r.work_m2), r.door_home, r.door_work,
           int(r.snap), [int(r[f'c{k_}'] * 100) for k_ in range(6)], mi.get(r['micro'], -1), ai.get(r['area'], -1), int(r.bld),
           [v for la, lo in h3.cell_to_boundary(hid) for v in (round((la - r.lat) * 1e5), round((lo - r.lon) * 1e5))],
           wi.get(r['ward'], -1), ci_.get(r['circle'], -1)]
          for hid, r in H.iterrows()]
json.dump({'source': 'HYD-geodb (OSM 2026-12-18 buildings and roads); H3 res 9', 'h3': list(H.index),
           'fields': ['lat', 'lon', 'home_m2', 'work_m2', 'door_home', 'door_work', 'snap_m', 'circ6x100', 'micro', 'area', 'buildings', 'ring_dlat_dlon_e5', 'ward', 'circle'],
           'micros': micros, 'areas': areas, 'wards': wards, 'circles': circles, 'cells': cellsj}, open(f'{OUT}/grid.json', 'w'), separators=(',', ':'))
print('wrote', len(cellsj), 'cells; with demand', int(((H.home_m2 + H.work_m2) > 0).sum()), '| median circuity', round(float(np.median(circ)), 2))
