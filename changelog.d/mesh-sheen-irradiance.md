---
section: Changed
commits:
  - perf(render): reuse indirect irradiance for material sheen
---
**Materials with sheen reuse the base layer’s indirect lighting.** The surface shader now samples the environment and light probes once for both layers, keeping direct lighting separate.
