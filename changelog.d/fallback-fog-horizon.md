---
section: Fixed
commits:
  - fix(render): honor the sky horizon for fallback fog sunlight
---
**Height fog respects sunset when it uses an authored sun direction.** When the procedural sky supplies a horizon and the scene has no directional light, the fallback light fades below that horizon while the ambient fog remains.
