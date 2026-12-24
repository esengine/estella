---
section: Added
commits:
  - "feat(gameplay): things move along paths in order, each placed by the GPU from the clock"
---
**Conveyor belts and queues of tens of thousands of items.** The `PathTraffic` resource in `esengine/gameplay` moves items along paths, none nearer the one before it than a spacing: `addPath` takes corners or a curve, `enter` puts an item on, `leave` takes one off and the ones behind it move up. Nothing runs for an item on its way. The engine is told when one comes or goes, and the GPU works out from the clock where each one is, on WebGL2 and WebGPU. They cast shadows, are lit and blur as other meshes do, a path can hang under a ship that moves, and a game with a server sets the clock from its ticks.
