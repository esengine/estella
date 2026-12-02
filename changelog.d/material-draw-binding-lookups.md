---
section: Changed
commits:
  - perf(render): reuse material layout lookups during binding
---
**Material drawing reuses material and layout lookups.** Shader layouts identify frame texture inputs at registration, so each draw can bind the current scene color, scene depth or screen color directly.
