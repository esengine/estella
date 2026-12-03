---
section: Changed
commits:
  - "perf(particles): run GPU emitters in mini-games through vertex feedback"
---
**GPU particles run on the GPU in mini-games.** WeChat and quick-game builds now carry the WebGL2 particle path, so an emitter with `gpuSimulation` draws its full count there instead of falling back to the CPU at 20,000 particles. The builds leave out the WebGPU kernel text they can never use; the WeChat engine grows by about 43 KB (12 KB with brotli). If a device's driver refuses the vertex programs, its GPU emitters go back to the CPU simulation on their own.
