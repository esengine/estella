---
section: Fixed
commits:
  - "fix(material): a vector or a colour written as a list of numbers is read - a material's [x, y, z] was dropped with a note in the diagnostics, so a sky planet was lit about the world's origin and drew flat; the inspector showed it as zeros"
---
**A material vector or colour can be written as a list.** `"u_centre": [x, y, z]` or `"u_tint": [1, 0.5, 0.2]` in a
`.esmaterial` is now read as the vector or colour it says; it used to be dropped (with only a diagnostic), so the material
drew with the parameter's default, and the inspector showed zeros.
