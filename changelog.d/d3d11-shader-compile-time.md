---
section: Changed
commits:
  - "perf(render): lit programs give the HLSL compiler no loop to unroll"
---
**Lit shaders compile about three and a half times faster on Windows Chrome's default D3D11 backend.** ANGLE hands each program to the HLSL compiler, which unrolled the soft shadow's fixed-count tap loops (85 taps), the tiled lights' 3 × 32 loop and, in water, the light loop's sun-through-water step; one lit variant took 37 s to compile there. The shadow taps are now one table walked with a count worked out per pixel, the tiled lights one loop over the tile's lights, and the sun through the water is worked out once before the light loop, with the same taps, weights and lights as before. Compiled one at a time, the Terrain & Water example's large programs took 43 s instead of 151 s; opened cold on D3D11 it is ready in about 22.6 s instead of 26.3 s, as programs compile in parallel and the water's (11 s) is now the longest. Pictures are unchanged: the shadow and lighting pixel gates pass on WebGL2 and WebGPU.
