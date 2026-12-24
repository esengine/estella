---
section: Fixed
commits:
  - "fix(render): what is remembered of a GPU object goes when the object does"
---
**A game that keeps loading and unloading no longer grows with every texture and buffer it has ever had.** Each GPU object is remembered so that it can be made again after a lost device, and since 0.105.0 the space for that stayed when the object went: over a hundred bytes for every texture, buffer and render target ever made. A streamed world, or an editor left open, grew for as long as it ran. The space goes with the objects now.
