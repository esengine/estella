---
section: Changed
commits:
  - perf(terrain): reuse settled virtual texture requests
---
**Terrain virtual textures spend less CPU time planning surface bakes.** A settled view reuses its page requests. When the view or terrain changes, the nearest pages still take priority.
