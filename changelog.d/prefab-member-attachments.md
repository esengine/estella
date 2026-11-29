---
section: Fixed
commits:
  - fix(scene): resolve prefab member attachments by stable address
  - fix(editor): preserve attachments to prefab members
---
**Scene objects and linked prefabs stay attached to prefab members after reopening or exporting.** The saved link uses the member's address, and streamed cell bounds include the attachment's full transform. If a member disappears during editing, the attachment moves to the host root and returns when the member is restored.
