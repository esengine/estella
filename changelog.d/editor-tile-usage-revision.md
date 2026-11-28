---
section: Fixed
commits:
  - fix(editor): cache tile usage by native layer revision
---
**Tile counts and selection outlines follow live tilemap edits and layer replacement.** Large, unchanged layers reuse their counts and bounds without rereading the chunk index each frame.
