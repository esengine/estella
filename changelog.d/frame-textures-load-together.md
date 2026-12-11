---
section: Fixed
commits:
  - "perf(assets): load a flipbook's frame textures several at a time"
---
**Sprite animations and timelines made of separate images load much sooner.** Their frame textures were read one after
another, so a clip of many frames waited for each round trip in turn. They now load several at a time, up to the
`preloadConcurrency` setting.
