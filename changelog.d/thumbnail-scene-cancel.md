---
section: Fixed
commits:
  - fix(editor): retry thumbnails cancelled by a scene switch
---
**Mesh and material thumbnails recover after a scene switch.** Visible tiles retry a preview cancelled by the outgoing scene, so the Content Browser and asset picker can show the picture without a manual refresh.
