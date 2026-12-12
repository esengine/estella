---
section: Fixed
commits:
  - fix(pipeline): park automatic draws while a headless driver owns the frame clock
---
**Headless captures can take full control of the frame clock.** A paused game kept drawing its menus between requested frames, inflating GPU timing measurements. A driver can now call `setPaused(true, { manualFrames: true })` to draw only when it steps the game. The Tropical Coast benchmark checks for extra draws on both WebGL2 and WebGPU. Player pause menus continue to redraw normally.
