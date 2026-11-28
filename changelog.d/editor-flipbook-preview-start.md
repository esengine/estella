---
section: Fixed
commits:
  - fix(editor): start flipbook previews when the new clip is drawable
---
**Flipbooks start at their first frame in the editor viewport after loading or replacing a clip.** Reading the animation and loading its opening texture no longer consume preview time. If the opening texture fails to load, subsequent frames can still play.
