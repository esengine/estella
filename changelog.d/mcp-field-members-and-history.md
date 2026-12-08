---
section: Fixed
commits:
  - fix(mcp): read field members and restore history in the fixture host
---
**MCP can read individual field members and undo or redo fixture scene edits.** A path such as `Transform.position.x` can be read back after an edit, and Undo and Redo work in the headless fixture host.
