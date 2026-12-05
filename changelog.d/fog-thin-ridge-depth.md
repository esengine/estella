---
section: Fixed
commits:
  - fix(render): keep unrelated depths out of fogged silhouettes
---
**Thin silhouettes in WebGL keep their fog when depth resolves to a clear sample.** Fog looks for a nearby surface with similar colour before borrowing its depth, and stacked fog effects use the same surface guide.
