---
section: Fixed
commits:
  - fix(navigation): make partial grid routes independent of cache state
---
**Partial grid paths stay consistent when an agent replans.** When a destination is disconnected, identical requests now return the same fallback endpoint and waypoints whether the navigation grid has already cached its connected regions or is seeing the request for the first time.
