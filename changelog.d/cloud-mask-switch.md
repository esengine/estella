---
section: Fixed
commits:
  - fix(render): refresh cloud masks when textures change
---
**Sky clouds update when their masks change.** Removing a mask restores procedural coverage immediately. Replacing a mask refreshes the baked panorama and discards the cloud and fog history that used the old mask.
