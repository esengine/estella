---
section: Fixed
commits:
  - fix(render): match cached custom skies to the scene sun
---
**Sunlight in cached skies.** Static custom skies now preserve the direction, colour and intensity of the scene sun when their panorama takes over. If the current light differs from the cached one, the sky renders live so light changes appear immediately.
