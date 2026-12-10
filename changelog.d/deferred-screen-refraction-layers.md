---
section: Fixed
commits:
  - fix(render): keep deferred screen materials out of refraction replay
---
**Screen effects preserve the sky behind cut-out geometry in refracting views.** A material scheduled after refraction no longer triggers the layered restore when it is the only blended draw, which keeps the original multisample colour available to the sky.
