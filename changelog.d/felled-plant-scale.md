---
section: Fixed
commits:
  - fix(foliage): scale fallen plant sinking by trunk height
---
**Felled trees sink according to their height and scale.** Large trunks used to move just a few world units before disappearing. For meshes with open bases, set `interaction.rootRadius` in mesh units to keep the rim below ground as the tree tips.
