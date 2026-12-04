---
section: Fixed
commits:
  - fix(render): fog covered WebGL samples before colour resolve
---
**Distance fog keeps its colour at antialiased edges on WebGL and WeChat Mini Games.** When distance fog leads the effects chain and the scene draws support it, depth-writing surfaces receive fog before the multisampled colour is resolved. This preserves the mixture of sky, foreground and distant geometry at the edge. Transparent draws in front of those surfaces keep their contribution.
