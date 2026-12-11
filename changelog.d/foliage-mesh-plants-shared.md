---
section: Fixed
commits:
  - "fix(foliage): a field of mesh plants draws one shared mesh per version and places each plant as an instance - each cell held a copy of the plant for every plant in it, and a field of an 800-vertex flower round a camera standing in it took gigabytes of video memory until the browser took the WebGL context away"
---
**A Foliage of mesh plants no longer runs the GPU out of memory.** Each cell of a Foliage whose plant is a mesh held a copy
of that mesh for every plant in it, so a dense field of a detailed plant (a few hundred flowers a cell, each 800 vertices)
took several gigabytes of video memory around a camera standing in it, and the editor lost its WebGL context. The field now
uploads its plant once per far version and draws every plant as an instance of it, which costs a cell its plants'
placements rather than their vertices. The plants, their far versions, wind and colours are drawn as before.
