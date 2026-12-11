---
section: Fixed
commits:
  - fix(render): isolate full-size texture restore failures
---
**Shared textures stop repeating failed full-size restores.** A fresh texture acquisition can try again, and a rejected streaming size no longer prevents a later full-size restore for 2D surfaces.
