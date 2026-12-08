---
section: Fixed
commits:
  - fix(render): exclude transparent space from local exposure
---
**Local Exposure keeps thin objects from washing out against transparent space.** It meters visible pixels, including opaque black shadows, and skips empty cells when smoothing the exposure map.
