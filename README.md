# Swish Hyderabad kitchen planner

Swish promises cooked food in 10 minutes from its own neighbourhood kitchens, fed by central prep. It runs in Bengaluru and NCR. This tool plans the Hyderabad entry: where the kitchens go, what share of orders reaches the door in 10 and 15 minutes, why the rest miss, and the cooks and riders it takes.

Built on [HYD-geodb](https://github.com/builtbypiyush/HYD-geodb), the Hyderabad base map. Not affiliated with Swish.

## What it answers

- **How wide should a kitchen reach?** Set the delivery radius at the top: 1, 1.5, 2, 2.5 or 3 km (default 2). Demand per street stays fixed, so a wider radius adds streets and minutes.
- **Where do kitchens go?** Pick GHMC circles or single areas. Each kitchen takes the radius disc with the most orders left. A kitchen takes up to 1,000 orders a day; past that a second kitchen opens next door. Placing stops when the next one would get under 300.
- **How many orders make 10 minutes?** Every order is run through the kitchen: accept, a queue at each station (hot line, fryer, cold, drinks) working in parallel, pack, the counter, a rider waiting at the kitchen, the ride by road, then the gate, the lift and the door.
- **How are they fed?** One central kitchen to start (up to 3) cooks the bases and sends them in chilled vans at 05:00, 10:00 and 16:00. Vans run nearest-next until full, past 2.5 hours, or past 75 minutes to the next drop. Orders beyond the van's stock sell out. Shows vans, van-km, supply cost per order and sold-out share by window.
- **Why do the rest miss?** The same day is replayed with no station queue, then no rider wait, then no rain. What is still late is distance and the gate. More cooks will not fix that. A closer kitchen will.
- **What crew does it take?** Stations and riders by kitchen and hour, sized until no hour has more than 5% of orders waiting 1.5 minutes in a queue, then fitted to three rider shifts, with rider cost per order.
- **What breaks it?** Nine cases: weekend, office lunch rush, a cook short, riders absent, evening downpour, match night, a new kitchen team, and all of them at once.

Madhapur circle, average-kitchen level, sized crew, one central kitchen:

| Radius | Kitchens | Orders a day | In 10 min | In 15 min | Turned away | Riders on roster |
|---|---|---|---|---|---|---|
| 1 km | 8 | 5,247 | 55% | 96% | 0.2% | 277 |
| 1.5 km | 9 | 5,498 | 57% | 97% | 0.7% | 296 |
| 2 km | 7 | 5,583 | 53% | 96% | 1.2% | 299 |
| 2.5 km | 9 | 5,840 | 55% | 96% | 0.7% | 321 |
| 3 km | 9 | 5,867 | 55% | 96% | 0.8% | 320 |

With kitchens sitting on the dense streets, the radius mostly decides how much thin fringe you also serve: it adds orders and riders, and barely moves the 10-minute share. Check placement with `node test/placement.js "circle:Madhapur" 2`.

Supply from the central kitchen runs about ₹1.3 to ₹1.9 an order on 2 to 3 vans.

## How Swish differs from a grocery dark store

| | Swish | Grocery quick commerce |
|---|---|---|
| Radius | about 1 km | 2 to 3 km |
| The slow step | cooking, item by item, at stations | picking from shelves |
| Promise | 10 min, reported against 15 | 10 to 20 min |
| Riders | own fleet, at the kitchen, one order a trip | pooled, batched |
| Demand | lunch from offices, dinner and late night from homes | through the day |

## Sources and assumptions

| Input | Value | Source |
|---|---|---|
| Radius | about 1 km reported; kitchens about 2 km apart | Swish, Sep 2026; Bain Capital Ventures |
| Central prep | part of the model | Bain Capital Ventures |
| Central kitchen inputs | 350 g bases an order, 15% buffer, 600 kg van, 75 min chilled limit, ₹2,800 van-day, ₹12/km, 8,000 kg/day | assumption |
| Prep, on time | prep under 4 min, 80%+ under 15 min | Swish blog, Sep 2026 |
| Kitchen size | mature about 800 a day, average about 550 | Inc42, Sep 2026 |
| Car speed | 17.2 km/h am rush, 15.2 pm, 18.4 off-peak | TomTom Traffic Index 2025, Hyderabad |
| Rain | rainy days by month | Weather Spark |
| Demand | building floor area, homes and offices apart | OpenStreetMap via HYD-geodb |
| Bike speed | 1.3 times car | assumption |
| Day shape, station times, gate times | see `DEFAULTS` in `core/swish-model.js` | assumption, labelled |
| Rider pay | ₹900 a day | one rider interview, not confirmed |

Where OpenStreetMap misses buildings, mostly the old city and the east, demand reads low.

## Run it

```
python3 -m http.server 8000      # then open http://localhost:8000
node test/run.js "circle:Madhapur" size     # the model from the command line
```

`index.html` is built from `src/index.src.html`: run `python3 src/build.py` after editing it.

## Layout

```
index.html               the planner
core/swish-model.js      the model: demand, placement, the order clock, causes, crew sizing. Runs in the browser and in node
core/worker.js           runs causes and crew sizing off the page
core/map-core.js         the HYD-geodb base map
data/                    HYD-geodb map layers, plus grid.json (19k H3 cells with demand, door times and road circuity)
pipeline/01_grid.py      builds grid.json from HYD-geodb
src/                     page source, design tokens and CSS
test/run.js              command-line runs
```

Map data © OpenStreetMap contributors (ODbL). Wards: Hyderabad Urban Observatory.
