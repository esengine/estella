---
section: Fixed
commits:
  - "fix(scene): publishSceneTextureMetadata is exported for the editor's preload"
  - "fix(editor): a scene's own nine-slice borders apply in the editor as they do at run time"
---
**Nine-slice borders a scene file declares show in the editor.** A scene's `textureMetadata` slice borders were applied when the game ran but not in the editor's viewport, which drew those sprites stretched plain.
