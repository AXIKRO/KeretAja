# Graph Report - KeretAja  (2026-12-20)

## Corpus Check
- 46 files · ~75,060 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 5 file(s) not represented in the graph (top: (none) 2, .lock 1, .webmanifest 1)

## Summary
- 473 nodes · 1125 edges · 17 communities (16 shown, 1 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 23 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## God Nodes (most connected - your core abstractions)
1. `planJourney()` - 27 edges
2. `onRequest()` - 26 edges
3. `PlannerTab()` - 23 edges
4. `Station` - 18 edges
5. `App()` - 18 edges
6. `requestJson()` - 15 edges
7. `compilerOptions` - 15 edges
8. `getStationById()` - 14 edges
9. `RailLine` - 14 edges
10. `parseGoogleMapsLink()` - 13 edges

## Surprising Connections
- `onRequest()` --calls--> `planJourney()`  [EXTRACTED]  (functions/api/[[path]].js -> server/multimodalPlanner.js)
- `onRequest()` --calls--> `getActiveTrains()`  [EXTRACTED]  (functions/api/[[path]].js -> server/railEngine.js)
- `onRequest()` --calls--> `getNearbyStations()`  [EXTRACTED]  (functions/api/[[path]].js -> server/railEngine.js)
- `onRequest()` --calls--> `getStationDepartures()`  [EXTRACTED]  (functions/api/[[path]].js -> server/railEngine.js)

Note: abridged report; full graph (graph.json / graph.html) was not pushed.
