---
section: Changed
commits:
  - perf(terrain): build only the target cut for a replacement planet atlas
---
**Planet terrain quality switches skip pages that would never be drawn.** The replacement atlas can use its streaming budget to reach the requested detail while the existing atlas stays visible.
