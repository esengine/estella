---
section: Changed
commits:
  - perf(render): skip texture demand when streaming is disabled
---
**Mesh rendering skips texture size estimates while texture streaming is off.** Turning the feature off clears queued estimates. Turning it back on collects fresh sizes for the current view.
