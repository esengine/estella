---
section: Changed
commits:
  - perf(navigation): find partial grid goals on region boundaries
---
**Agents can replan faster when a navigation grid becomes disconnected.** The engine checks the reachable region's boundary for the closest fallback, preserving the endpoint and waypoints for the same request.
