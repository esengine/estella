---
section: Fixed
commits:
  - fix(viewport): project widget drops through the target Canvas
  - fix(editor): place dropped widgets and images at the visible pointer
---
**Widgets and UI images land at the pointer on transformed Canvases.** Viewport drops use the target container’s layout plane and camera, including on mirrored screen-space Canvases and tilted Canvases in a perspective view.
