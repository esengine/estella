---
section: Fixed
commits:
  - fix(editor): expire HLOD proxies when a mesh UUID changes path
---
**HLOD marks proxies out of date when their mesh UUID resolves to a different file.** Other clusters that directly reference the unchanged destination file can keep their proxies.
