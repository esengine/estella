---
section: Fixed
commits:
  - fix(render): preserve volumetric fog behind its start distance
---
**Height Fog keeps distant haze visible through narrow gaps.** Distant surfaces keep their volumetric light between nearby objects that sit in front of the fog.
