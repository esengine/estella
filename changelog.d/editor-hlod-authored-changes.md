---
section: Changed
commits:
  - perf(editor): keep HLOD clusters current through preview changes
---
**HLOD cluster results stay current while cells stream or the preview world is rebuilt.** The panel refreshes when the authoring scene or a proxy dependency changes, avoiding repeat scans of the same scene during preview work.
