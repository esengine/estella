---
section: Fixed
commits:
  - fix(render): refresh partially shadowed fog after caster motion
---
**Volumetric fog responds to moving shadows sooner.** A partial shadow no longer lingers when a moving object uncovers a sunlit region, and the newly cast shadow appears on the first frame.
