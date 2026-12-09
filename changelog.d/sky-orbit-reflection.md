---
section: Fixed
commits:
  - fix(render): preserve the orbital atmosphere in sky reflections
---
**Sky reflections preserve the thin atmospheric limb from orbit.** Environment maps sample the atmospheric and ground horizons separately, and dim the ground bounce by the air between it and the camera.
