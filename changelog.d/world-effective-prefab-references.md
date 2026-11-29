---
section: Fixed
commits:
  - fix(world): validate effective prefab entity references after instance edits
---
**Play and export validate the prefab links that survive instance edits.** Replaced references and links removed with a component or member no longer block the cut. Prefab-local links stay separate from scene entity IDs, and the manifest records only effective links into the persistent world.
