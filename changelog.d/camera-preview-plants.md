---
section: Fixed
commits:
  - "feat(residency): a place the editor previews the world from grows chunks round it - previewViewpoint names a camera the editor draws besides its own view, so plants, rules and voxels stand round it too, and it lapses when no longer named"
  - "fix(editor): a camera preview shows the plants round the camera - the grass was grown only round the editor's own view, so a camera standing elsewhere drew bare ground; a previewed camera is now a place plants grow round, and a capture waits for them"
---
**A camera preview shows the grass round the camera.** In the editor, plants grown cell by cell (a Foliage, a land's grass) and
other procedural chunks were made only round the editor's own view, so the Camera Preview panel and `capture_camera_preview`
of a camera standing elsewhere drew its ground bare. A previewed camera is now a place they grow round as well, and a capture
waits for them to stand.
