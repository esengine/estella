---
section: Fixed
commits:
  - "fix(render): a penumbra's taps turn by the pixel, not by a hash of the position - the hash was chaotic, so the rounding a rebase changes regrained every soft shadow, and 19 scenes drew differently from another render origin"
---
**Soft shadows keep their grain when the render origin moves.** A penumbra's samples were turned by a hash of the surface
position measured from the render origin, and the hash changes completely with the last bits of that position: every rebase
regrained every soft shadow on screen. They turn by the pixel now, on WebGL and WebGPU alike, so a frame drawn from another
origin is the same frame.
