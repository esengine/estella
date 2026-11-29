---
section: Fixed
commits:
  - fix(editor): share Escape handling between Settings and Quick Open
---
**Escape closes Go to Anything without losing an open Settings window.** The Settings search keeps its text and regains focus when the palette closes. Escape during text composition stays with the input method in either search field.
