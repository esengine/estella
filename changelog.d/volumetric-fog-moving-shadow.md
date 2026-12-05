---
section: Fixed
commits:
  - fix(render): refresh fog when moving casters change its lighting
---
**Volumetric fog responds to large changes from moving shadow casters.** When a fog ray's light estimate changes sharply, a full march checks the current lighting before the effect reuses its previous samples.
