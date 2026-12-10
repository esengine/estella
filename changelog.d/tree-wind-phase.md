---
section: Fixed
commits:
  - fix(render): keep tree wind stable when rebasing large worlds
---
**Trees keep their wind motion when the camera crosses a render origin boundary.** Trees and grass sample gusts in the same coordinate frame, and neighboring trees retain their individual sway in large scenes.
