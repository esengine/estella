---
section: Fixed
commits:
  - fix(render): clip world masks in the camera capture viewport
---
**Scissor masks stay aligned in inset and split-screen cameras.** Masked content now appears inside its intended bounds when a camera captures the scene before compositing.
