---
section: Fixed
commits:
  - fix(render): filter narrow highlights on glossy foliage
---
**Glossy foliage highlights stay steadier as the view moves.** Foliage and water use the same perspective footprint filter for narrow highlights. Reflections and direct lighting on foliage use the same filtered roughness.
