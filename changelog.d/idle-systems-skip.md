---
section: Changed
commits:
  - "perf(app): a frame costs less when nothing is happening - systems whose components no entity has are skipped without asking a query, more of the engine's own are, and a query reads the core's activity epoch from its heap"
---
**A frame where nothing happens costs less CPU.** More of the engine's systems now run only while an entity has the component they work on: static batching, wind wakes and bursts, dynamic GI, blob shadows, safe areas, world anchors, UI controllers and gears, canvas effects and UI render order. Whether they run is decided again only when entities or components are added, removed, enabled or disabled, and a query no longer calls into the engine to learn that nothing was. With drawing left out on a still screen and the CPU slowed five times, the Lighting 3D example goes from 0.79 to 0.56 ms a frame and the UI List example from 1.10 to 0.80. `addSystemToSchedule` takes `activeWhile` beside `activeWhen`, for a system whose work outlives its components.
