---
section: Fixed
commits:
  - "perf(render): a camera drawn into a picture of its own leaves the screen's targets as they are"
  - "fix(editor): the count of GPU objects waits for a camera preview on its way back"
---
**The Camera preview no longer has the whole view's render targets made again at every refresh.** Drawing a camera into a picture of another size (the editor's preview of a selected camera, `renderCameraFrame` with a target) let go of every render target of the screen, shadow maps included, and the next frame made them again. They stay now, and are let go only when the screen itself has changed size. `resource_census` also waits for a preview that is still being read back, so two counts of the same scene agree.
