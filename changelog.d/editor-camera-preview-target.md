---
section: Fixed
commits:
  - fix(editor): keep camera preview frames scoped to their target
---
**Camera previews stay with the selected camera.** Scene edits keep the preview updating, switching cameras clears the old frame, and a camera that becomes available after opening the preview starts rendering automatically.
