---
section: Fixed
commits:
  - fix(render): recover water reflections at skipped silhouettes
---
**Water reflections have fewer gaps along object silhouettes.** When a ray passes a nearby object between two steps, the water checks between those steps for the missing reflection.
