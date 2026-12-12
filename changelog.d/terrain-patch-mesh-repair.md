---
section: Fixed
commits:
  - fix(terrain): restore mesh bindings on reused ground patches
---
**Reused terrain patches recover their mesh and bounds.** Flat and planetary ground restore stale renderer bindings when laying out resident pages. Flat patches also restore their full depth for culling.
