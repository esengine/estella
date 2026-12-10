---
section: Fixed
commits:
  - fix(render): recover water receivers at foreground edges
---
**Water refraction blends correctly at antialiased foreground edges.** When the resolved depth belongs to a nearer object, water looks for a nearby sample behind its surface before taking its colour and depth.
