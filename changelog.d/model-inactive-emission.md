---
section: Changed
commits:
  - perf(render): skip inactive emissive maps on Model surfaces
---
**Model materials with no emission skip the emissive texture lookup.** Model and Ground Blend still sample the emissive map when the material contributes emissive colour.
