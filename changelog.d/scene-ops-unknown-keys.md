---
section: Fixed
commits:
  - "fix(mcp): apply_scene_ops refuses a key an op does not read - a create given `prefab` made an empty entity and said nothing; the reply now names what the op takes and what was meant, and the tool text says a prefab is placed with template \"prefab:<path>\""
---
**apply_scene_ops says when an op is given a key it does not read.** A create given `prefab` used to make an empty entity without a word; the call is now refused with what the op takes and what was likely meant (a prefab is placed with `template: "prefab:<path>"`).
