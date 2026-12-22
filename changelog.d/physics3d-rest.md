---
section: Changed
commits:
  - "perf(physics3d): bodies are made and moved for what changed, and the rest of the world is not read"
---
**A 3D physics step no longer reads every body that is standing still.** Before each step the engine compared every collider with its entity: 2.7 ms a step for 5,000 resting bodies on a desktop, with Jolt or PhysX. It now follows what was spawned, moved, changed or removed, and a resting world costs 0.02 ms. `Physics3DQueries.syncBodies()` brings the bodies up to date between steps, so a query meets what was set down in the same frame.
