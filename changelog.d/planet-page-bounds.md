---
section: Fixed
commits:
  - fix(planet): protect visible pages and reuse their culling bounds
---
**Planet terrain keeps visible pages in use while new pages stream into a full atlas.** Resident pages also reuse their culling bounds until their heights or the planet's geometry changes.
