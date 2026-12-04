---
section: Changed
commits:
  - perf(render): skip noise samples outside cloud density bounds
---
**Sky Atmosphere skips noise work where the main cloud layer is empty.** The sky, cloud-shadow map and fog shafts share a cloud-density calculation that checks how much the remaining noise can contribute before sampling it.
