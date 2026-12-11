---
section: Fixed
commits:
  - fix(render): keep planetary fog samples on the sunlit side of shadows
---
**Planetary fog no longer leaks light across shadow boundaries at low fog step counts.** Each step that crosses the planet's shadow integrates the sunlit air at its own density and samples scene shadows there.
