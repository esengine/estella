---
section: Fixed
commits:
  - fix(render): keep the previous material when a runtime shader variant fails
---
**A failed runtime shader compile keeps the previous material.** When the renderer rejects the requested variant during a switch, the material keeps drawing with its previous shader and switch values, and the update can continue. The native Dawn renderer now reports invalid WGSL at shader creation, before an invalid module can disrupt the frame.
