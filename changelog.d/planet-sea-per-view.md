---
section: Fixed
commits:
  - fix(terrain): aim shallow-water detail for each camera
---
**Shallow planet seas retain their shoreline in split-screen views.** Each camera aims the finer portion of the sea mesh before it draws, so the second view can show submerged ground and shoreline foam alongside the first.
