---
section: Changed
commits:
  - perf(terrain): reuse stable planet node placement
---
**Stable planet terrain takes less CPU work per frame.** Resident ground reuses its render nodes while the selected pages, material and node components stay the same.
