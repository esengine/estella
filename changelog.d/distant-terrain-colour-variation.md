---
section: Fixed
commits:
  - fix(terrain): preserve large-world layer colour variation
---
**Terrain layers keep smooth colour variation far from the world origin.** Each layer retains its own world-space pattern as it blends with its neighbours, and baked terrain pages match live shading.
