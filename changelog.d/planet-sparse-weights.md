---
section: Fixed
commits:
  - fix(terrain): preserve the base colour on unpainted planets
---
**Unpainted areas of a planet keep the first layer's colour.** Planets using layer colours and planets using tinted textures now share the same fallback when a generator leaves all paint weights empty.
