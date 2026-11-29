---
section: Fixed
commits:
  - fix(asset): publish live replacement fields together per component
---
**Hot reload preserves other asset loads on the same component.** Replacing a shared texture updates its fields together, and a normal map still loading on that component can finish and bind normally.
