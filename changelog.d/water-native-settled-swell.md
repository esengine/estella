---
section: Fixed
commits:
  - fix(water): sample settled swell on native renderers
---
**Floating bodies can follow sheltered waves on native builds.** Water height queries read the GPU's settled swell when the zone's wavelets are enabled, including the calmer water behind obstacles.
