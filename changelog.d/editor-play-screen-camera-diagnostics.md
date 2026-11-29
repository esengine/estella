---
section: Fixed
commits:
  - fix(editor): explain when authored cameras cannot draw in Play
---
**Explain missing game views in Project Health.** The camera check now reports when the authored cameras are switched off, in disabled entities, missing a Transform, using empty viewports, or drawing only to render textures. A valid split-screen camera satisfies the check.
