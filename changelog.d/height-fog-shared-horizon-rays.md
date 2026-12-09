---
section: Fixed
commits:
  - fix(render): stabilize height fog along distant silhouettes
---
**Volumetric height fog stays consistent across distant silhouettes.** The sky and terrain can share shadow samples when both rays travel through the entire fog volume. Nearby surfaces still stop their own rays, while distant ridges avoid a noisy strip where the fog meets the sky.
