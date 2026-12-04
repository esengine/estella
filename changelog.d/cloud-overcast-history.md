---
section: Fixed
commits:
  - fix(render): refresh cloud transmission after overcast cuts
---

**An abrupt overcast change updates cloud transmission immediately.** Realtime clouds, baked panoramas and volumetric fog refresh their history even when cloud coverage stays the same. Gradual weather blends continue to reuse history.
