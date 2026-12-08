---
section: Fixed
commits:
  - fix(render): cancel sky lighting captures when the sky changes
---
**Sky lighting updates when a different sky takes over.** Switching skies or turning off sky lighting cancels the previous capture and clears its environment, so a late readback cannot tint the new scene.
