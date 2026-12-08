---
section: Changed
commits:
  - "feat(terrain): ground with a modifier laid over it has its pages drawn by the GPU too - 432 pages in 12 frames where the main thread took 21, and 41 against some 200 at a fifth of the CPU speed"
  - "fix(settings): Ground pages on the GPU says ground under a modifier is drawn by the GPU too"
---
**Ground with a modifier laid over it has its pages drawn by the GPU too.** A modifier (a plot levelled for a building, a bed cut for a lake) is code, which no shader runs, so one modifier anywhere sent every page of a heightmap terrain back to the main thread: the slowest way a ground is made, and the usual case in a game that builds on its ground. Now only the samples a modifier can reach are worked out on the CPU, and the shader draws the rest of each page, the slopes and the layer weights of all of it. With four modifiers on a ground of 432 pages (a desktop, WebGL2), every page is there 12 frames after the scene loads with 5 of them long, where the main thread took 21 with 13; at a fifth of that CPU speed, 41 frames against some 200. The pictures match the CPU's pages to within one step of 255 but for a few pixels on a cut's edge. A ground's first pages also no longer wait for the page programs to compile: until the programs have drawn once, the CPU makes the pages, and they are drawn again by the GPU when it can.
