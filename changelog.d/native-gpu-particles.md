---
section: Fixed
commits:
  - fix(render): enable GPU particles in native builds
---
**Native exports can run GPU particle emitters.** Emitters with GPU Simulation enabled now use a compatible native GPU backend and fall back to CPU simulation when needed.
Screen-space UI emitters continue to run on the CPU so they draw in the overlay.
