---
section: Changed
commits:
  - "perf(render): sprites that did not change are not walked again - kept in chunks of their draws, replayed by copying them in and culled whole, with sprites that would merge pushed as one draw"
---
**A scene of sprites that do not change costs the renderer far less each frame.** Sprites are kept in chunks of 256, in
the order they are drawn. A chunk none of whose sprites changed is copied in whole and culled as one box, and is not
walked again. Sprites that would merge are pushed as one draw instead of one each. In a scene of 4,096 still sprites,
walking and merging the sprites went from about a fifth of the frame to about a twentieth. A moving sprite rebuilds only
its own chunk. Adding or removing sprites, or a camera that is not orthographic, still walks every sprite as before.
