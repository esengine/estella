---
section: Fixed
commits:
  - fix(ui): isolate world anchor visibility by scene
---
**World anchors restore only the markers they hid.** Separate previews keep their own visibility, replacement UI nodes retain their authored display, and removing an anchor restores a marker that the anchor hid behind the camera.
