---
section: Fixed
commits:
  - fix(sdk): align terrain and field API declarations across entry points
---
**Terrain region options are available from the SDK entry points.** Custom terrain sources can import `TerrainRegionOptions` wherever they use `TerrainSource`. The shared `readFieldPath` keeps its `Record<string, unknown>` input type.
