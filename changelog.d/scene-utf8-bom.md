---
section: Fixed
commits:
  - fix(scene): accept UTF-8 BOMs in scene delivery
---
**Scenes saved with a UTF-8 byte-order mark can be packaged and loaded.** Their referenced assets, texture settings and streamed cells are handled the same way as for other UTF-8 scenes. Packaging removes the mark from the output copy and preserves the project file.
