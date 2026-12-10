---
section: Fixed
commits:
  - fix(render): capture lighting probes at their rebased centres
---
**Live lighting and reflection probes capture the room around them in large worlds.** Parented probes keep their local offset so nearby colors are sampled from the same place where the probe applies. Live probes also use the same capture path in native builds.
