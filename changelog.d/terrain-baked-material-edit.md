---
section: Fixed
commits:
  - fix(terrain): refresh baked surfaces after material edits
---
**Baked terrain follows edits to its material.** Changing a terrain material in place now refreshes its virtual texture pages, so distant ground matches live terrain as material parameters change.
