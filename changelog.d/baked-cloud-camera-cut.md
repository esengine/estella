---
section: Fixed
commits:
  - fix(render): refresh baked clouds after camera cuts
---
**World-anchored clouds follow large camera jumps immediately.** The sky uses realtime clouds while it refills the baked panorama from the new camera position.
