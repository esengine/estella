---
section: Fixed
commits:
  - fix(terrain): keep planets visible on the first rebased frame
---
**Planet terrain stays visible when a camera shifts the render origin.** The planet's material now updates its centre before the first draw that uses the new origin, including camera redraws in the editor.
