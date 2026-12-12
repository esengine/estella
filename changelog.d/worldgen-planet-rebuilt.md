---
section: Fixed
commits:
  - fix(worldgen): a world on a planet that is taken down to be built again waits for it again - it went on making chunks on a planet that was no longer there, and each failed until the plan changed, so a planet whose ground came from a recipe lost the chunks made in the moment it was rebuilt
---
**A WorldGen on a planet survives the planet being rebuilt.** When a planet is built again (its recipe has loaded, or changed), the world laid out on it now waits for it and lays itself out again. It used to keep making chunks on the planet that had gone. Each of those chunks failed with "Cannot read properties of null (reading 'radius')" and stayed bare until something else changed.
