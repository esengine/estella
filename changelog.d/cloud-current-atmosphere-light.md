---
section: Fixed
commits:
  - fix(render): light clouds with the current atmosphere
---
**Clouds reflect brightness changes on the frame they occur.** Realtime history and baked panoramas store scattering and transmittance, and the composite applies the current sky lighting.
