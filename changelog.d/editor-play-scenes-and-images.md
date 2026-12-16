---
section: Fixed
commits:
  - "fix(play): the scenes a build ships are one rule, which Play reports against"
  - "fix(editor): a JPEG is a texture, a scene loaded by automation opens its prefab instances, and Play says when it switches to a scene a build leaves out"
---
**Play warns when a game switches to a scene an exported build would not ship.** Play can still open every scene in the project, but switching to one outside the scenes folder or excluded from packaging now logs that the build leaves it out, where switching to it fails. JPEG and GIF images are textures in the editor as they are in the engine, so a texture slot and the Flipbook editor take them. A scene opened through the editor's automation tools shows its prefab instances instead of leaving them out.
