---
section: Fixed
commits:
  - fix(render): capture depth for planet seas without post effects
---
**Planet Sea shows shallows and shoreline foam in views without post-processing.** The material requests the existing scene-depth capture on devices that support it, including Gamma projects with an empty effect stack.
