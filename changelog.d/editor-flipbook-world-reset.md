---
section: Fixed
commits:
  - fix(editor): reset flipbook previews when the world is rebuilt
---
**Flipbook previews follow the current scene and clip.** Rebuilding the world starts preview playback from the beginning, and an unreadable clip restores the sprite's authored appearance until the clip is repaired.
