---
section: Fixed
commits:
  - fix(render): preserve distant scene depth for water and refraction
---
**Distant deep water retains its depth and colour.** Scene depth copies preserve distances beyond the old 67-million-unit limit, keeping deep beds from shading as shallows. Water, waterfalls, and planetary seas also support the renderer's experimental logarithmic depth encoding.
