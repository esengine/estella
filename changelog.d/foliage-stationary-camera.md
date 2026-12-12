---
section: Fixed
commits:
  - fix(foliage): refresh distance bands when the ground moves under a stationary camera
---
**Grass and trees stay visible when the ground changes height.** Distant foliage now updates even when the camera stays still as you move a field, edit the terrain or wait for its height data to load. Switching between a camera and a streaming source at the same position also refreshes the visible area.
