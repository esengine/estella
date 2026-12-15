---
section: Fixed
commits:
  - "fix(render): keep the grazing planet fog shadow on Metal"
---
**A planet's shadow in height and volumetric fog is in the right place at grazing angles on Macs and iPhones.** Under
WebGPU on Metal the line between lit and shadowed fog sat too low.
