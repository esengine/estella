---
section: Changed
commits:
  - perf(render): reuse sky lighting while hidden cloud layers drift
---
**Sky lighting skips recurring bakes caused by clouds below the camera.** Visible cloud layers still update lighting and reflections as they move. Crossing a cloud layer's top invalidates the cached lighting even for a small change in altitude.
