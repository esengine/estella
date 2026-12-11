---
section: Fixed
commits:
  - fix(terrain): return completed asynchronous planet point samples
---
**Ground queries can read asynchronously generated planets.** Height, paint, and field queries at a point share a single pending sample and can read its result when the generator finishes.
