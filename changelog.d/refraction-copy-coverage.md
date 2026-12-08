---
section: Changed
commits:
  - fix(render): preserve coverage in the refraction scene copy
---
**Scene-colour copies retain coverage for transparent compositing.** A valid `u_sceneColor` or `u_screenColor` copy supplied to a material encodes the captured alpha in the range 0 to 0.5. Material shaders recover coverage with `clamp(alpha * 2, 0, 1)`. Checking for alpha below 0.75 still distinguishes a copy from the white fallback.
