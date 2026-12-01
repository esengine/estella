---
section: Added
commits:
  - feat(editor): set_parent places an entity before or after a sibling
  - docs(ui): say that Canvas.layer culls and the hierarchy orders
---
**Agents can reorder siblings, which is how screen UI changes what draws on top.** `set_parent` takes `before` or `after` a sibling, and the `apply_scene_ops` parent op takes the same, doing what dragging a row between two others in the Hierarchy does: the entity becomes that sibling's sibling, right before or after it, in one undo step, and the reply lists the siblings in their new order. Screen UI draws in that order, root Canvases included, so this is the way to bring a panel forward. `Canvas.layer`, which agents tried instead, only says which cameras draw that UI and which picture a `CanvasEffect` takes; its tooltip and the screen-UI guide now say so.
