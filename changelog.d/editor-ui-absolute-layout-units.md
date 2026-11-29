---
section: Fixed
commits:
  - fix(editor): author absolute UI offsets in layout coordinates
  - fix(ui): preserve absolute offsets under transformed canvases
---
**Absolute UI offsets stay correct under transformed Canvases.** World-position edits, anchor offsets, and the switch from flow to absolute positioning use each widget’s parent layout dimensions. Percent insets keep their units, and switching out of flow captures the resolved position and size in layout pixels.
