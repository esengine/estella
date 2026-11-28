---
section: Changed
commits:
  - perf(input): index action edges by physical input
---
**Action maps do less work during input bursts.** All maps share the frame's keyboard and mouse event index, so each action reads only events from its own bindings while preserving tap order across devices.
