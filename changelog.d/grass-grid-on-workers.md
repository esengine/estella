---
note: Turning the editor's view over a large field of grass and water stutters far less.
commits:
  - "perf(foliage): a grass cell's grid of the ground is made on the workers - each cell asked a thousand questions of the ground on the main thread, a bicubic read and a normal each, in the frame the cell came into reach"
---
