---
section: Fixed
commits:
  - fix(render): a pipeline goes with its program, and the 3D rain gives back its shader
---
**Pressing Play again and again no longer piles up render pipelines.** Every pipeline a game made was kept until the editor
closed, though the shader it was for had gone with Stop. A 3D scene with 48 shader programs left about 63 of them behind at
each Play, and under WebGPU each held an object of the graphics driver. The 3D rain left two shader programs behind as well.
