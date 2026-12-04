---
section: Fixed
commits:
  - fix(render): keep WebGL color samples through layered refraction
---
**WebGL2 and WeChat Mini Games preserve antialiased edges when glass and transparent objects share a view.** The renderer keeps the original colour samples for the final blend and preserves pre-scene guides in the refracted view. A view with a material that cannot write the extra colour output uses the resolved-colour path.
