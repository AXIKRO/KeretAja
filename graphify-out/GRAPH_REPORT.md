# Graph Report - KeretAja  (2026-12-20)

## Corpus Check
- 46 files · ~75,060 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 5 file(s) not represented in the graph (top: (none) 2, .lock 1, .webmanifest 1)

## Summary
- 473 nodes · 1125 edges · 17 communities (16 shown, 1 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 23 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Community 0
- Community 1
- Community 2
- Community 3
- Community 4
- Community 5
- Community 6
- Community 7
- Community 8
- Community 9
- Community 10
- Community 11
- Community 12
- Community 13
- Community 14
- Community 15
- Community 16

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

## Surprising Connections (you probably didn't know these)
- `onRequest()` --calls--> `planJourney()`  [EXTRACTED]
  functions/api/[[path]].js → server/multimodalPlanner.js
- `onRequest()` --calls--> `getActiveTrains()`  [EXTRACTED]
  functions/api/[[path]].js → server/railEngine.js
- `onRequest()` --calls--> `getCurrentWibHHMM()`  [EXTRACTED]
  functions/api/[[path]].js → server/railEngine.js
- `onRequest()` --calls--> `getNearbyStations()`  [EXTRACTED]
  functions/api/[[path]].js → server/railEngine.js
- `onRequest()` --calls--> `getStationDepartures()`  [EXTRACTED]
  functions/api/[[path]].js → server/railEngine.js

## Import Cycles
- None detected.

## Communities (17 total, 1 thin omitted)

### Community 0 - "Community 0"
Cohesion: 0.06
Nodes (57): createInIsolateRateLimiter(), geoRateLimit, httpError(), jsonResponse(), onRequest(), readJsonBody(), reportsWriteRateLimit, SECURITY_HEADERS (+49 more)

### Community 1 - "Community 1"
Cohesion: 0.07
Nodes (65): buildTransitGoogleMapsUrl(), computeOjolFareRange(), computeRoute(), fetchOsrmBaseRoute(), fetchOsrmStationTable(), fetchPhotonPlaces(), getTrafficMultiplier(), getWibClockInfo() (+57 more)

### Community 2 - "Community 2"
Cohesion: 0.07
Nodes (54): JourneyPlanResponse, LocationInputValue, RoutineTrip, SavedPlace, UserPreferences, App(), loadCatalog(), AppTab (+46 more)

### Community 3 - "Community 3"
Cohesion: 0.06
Nodes (39): dependencies, express@^5.1.0, lucide-react@^0.511.0, maplibre-gl@^5.3.0, react@^19.1.0, react-dom@^19.1.0, devDependencies, @types/react@^19.1.0 (+31 more)

### Community 4 - "Community 4"
Cohesion: 0.09
Nodes (31): react, PlanTimeMode, accessModeLabel(), getCurrentWibHHMM(), getSafetyBadgeLabel(), getVariantTabShortLabel(), PlannerTab(), buildCalendarPayload() (+23 more)

### Community 5 - "Community 5"
Cohesion: 0.13
Nodes (15): assert_single_h1_and_no_overflow(), attach_error_listeners(), cleanup_runtime_reports(), http_json(), main(), run_t1_responsive_integrity(), run_t2_backward_planning_n_minus_1(), run_t3_desktop_multimodal() (+7 more)

### Community 6 - "Community 6"
Cohesion: 0.22
Nodes (21): ALLOWED_HOSTS, assertSafeResolvedHost(), badRequestError(), expandIPv6Groups(), extractCoordinatesFromHtml(), extractCoordinatesFromUrl(), extractLabelFromUrl(), hasValidMapsPath() (+13 more)

### Community 7 - "Community 7"
Cohesion: 0.13
Nodes (18): RailLeg, TripDetail, DEFAULT_CENTER, FALLBACK_JAKARTA_PUSAT, formatStationShortLabel(), formatTrainCode(), getLegCorridorStations(), hasWebGLSupport() (+10 more)

### Community 8 - "Community 8"
Cohesion: 0.22
Nodes (17): RailLine, Station, TrainDeparture, LiveMapViewProps, formatWibClockHHMM(), QUICK_LOKAL_STATION_IDS, ScheduleTab(), handleToggleFavorite() (+9 more)

### Community 9 - "Community 9"
Cohesion: 0.11
Nodes (17): compilerOptions, allowSyntheticDefaultImports, esModuleInterop, forceConsistentCasingInFileNames, isolatedModules, jsx, lib, module (+9 more)

### Community 10 - "Community 10"
Cohesion: 0.17
Nodes (16): ActiveTrainPosition, JourneyPlanRequest, ReportCategory, VoteType, ActiveTrainsResponse, CreateReportPayload, fetchActiveTrains(), fetchRailGeometry() (+8 more)

### Community 11 - "Community 11"
Cohesion: 0.24
Nodes (9): GeoSearchResult, isLikelyGoogleMapsUrl(), LocationInput(), handleInputChange(), handlePaste(), handleResolveGoogleMapsLink(), sourceTagLabel(), parseGoogleMapsUrl() (+1 more)

### Community 12 - "Community 12"
Cohesion: 0.15
Nodes (12): AccessMode, CommunityReport, JourneyVariant, LastMileOption, LatLng, RailOperator, RoadLeg, SafetyMode (+4 more)

### Community 13 - "Community 13"
Cohesion: 0.33
Nodes (8): StationAccessDetail, TransitConnector, formatRupiah(), getConnectorModeLabel(), SheetTab, StationAccessSheet(), fetchStationAccess(), fetchStationDepartures()

### Community 14 - "Community 14"
Cohesion: 0.29
Nodes (6): haversineMetersClient(), handleFindNearestStation(), resolveNearest(), handleFindNearbyStations(), handleSelectStation(), fetchNearbyStations()

### Community 15 - "Community 15"
Cohesion: 0.40
Nodes (4): buildCommand, outputDirectory, rewrites, version

## Knowledge Gaps
- **1 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `express` connect `Community 3` to `Community 0`?**
  _High betweenness centrality (0.367) - this node is a cross-community bridge._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.058596491228070174 - nodes in this community are weakly interconnected._
- **Why does `react` connect `Community 4` to `Community 2`, `Community 3`, `Community 7`, `Community 8`, `Community 11`, `Community 13`?**
  _High betweenness centrality (0.183) - this node is a cross-community bridge._
- **Should `Community 1` be split into smaller, more focused modules?**
  _Cohesion score 0.06807511737089202 - nodes in this community are weakly interconnected._
- **Why does `lucide-react` connect `Community 3` to `Community 2`, `Community 4`, `Community 7`, `Community 8`, `Community 11`, `Community 13`?**
  _High betweenness centrality (0.169) - this node is a cross-community bridge._
- **Should `Community 2` be split into smaller, more focused modules?**
  _Cohesion score 0.07213114754098361 - nodes in this community are weakly interconnected._
- **Should `Community 3` be split into smaller, more focused modules?**
  _Cohesion score 0.06201550387596899 - nodes in this community are weakly interconnected._