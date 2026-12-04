---
section: Fixed
commits:
  - fix(render): keep cloud bakes across realtime views
---

**Baked and realtime clouds can run in the same frame.** A camera that uses realtime clouds no longer clears another camera's panorama bake.
