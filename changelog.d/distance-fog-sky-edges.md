---
section: Fixed
commits:
  - fix(render): apply distance fog to covered skyline samples
---
**Distance fog preserves smooth silhouettes against the sky.** When a sky replaces the background, the fog shades the covered part of each edge pixel and the sky fills the rest, regardless of their order in the volume.
