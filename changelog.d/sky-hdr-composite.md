---
section: Fixed
commits:
  - fix(render): preserve HDR sky color at terrain silhouettes
---
**Very bright skies keep their colour through fog and grading.** Sky radiance now fits the HDR target as a layer so terrain colour and coverage remain available to later effects.
