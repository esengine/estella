---
section: Fixed
commits:
  - fix(render): preserve HDR colour through lens flare and exposure
---
**Bright lens flares and positive exposure keep their colour.** Lens flare and automatic exposure now fit their output to the HDR target using the same channel-preserving rule as Bloom, so later grading and tone mapping receive representable colour values.
