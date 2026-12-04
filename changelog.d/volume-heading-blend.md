---
section: Fixed
commits:
  - fix(render): blend atmosphere headings along the shortest arc
---
**Overlapping volumes no longer swing sunlight and wind around the long way across 0°.** Sky, height fog, light shafts, contact shadows and mist use the shortest turn between authored headings. A lone volume keeps its chosen direction through its fade.
