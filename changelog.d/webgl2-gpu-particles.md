---
section: Changed
commits:
  - "perf(particles): simulate GPU emitters on WebGL2 with transform feedback"
---
**GPU particles run on the GPU in WebGL2 too.** An emitter with `gpuSimulation` used to fall back to the CPU, capped at 20,000 particles, wherever the device had no compute shaders. On WebGL2 the same simulation now runs as two vertex stages whose outputs are kept (transform feedback), so a web build without WebGPU draws the full emitter: shapes, noise, force fields, over-life curves, orbits, sprite sheets, and floor and distance-function collision. A fountain of 20,000 particles took 2.4 to 2.9 ms a frame instead of 58 ms in a headless browser with the CPU slowed to phone speed. On WebGL2 an emitter with a sub-emitter, a trail, depth collision or collision events still runs on the CPU, and mini-game runtimes still use the CPU simulation.
