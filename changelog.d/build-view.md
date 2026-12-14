---
section: Added
commits:
  - feat(gameplay): tilt third-person views and cancel stale build previews
---
**A third-person view can tilt the camera for building and ease back to the player's orbit.** Set `pitchOffset` in degrees on a named view. The camera respects its pitch limits. Pass `null` to `Builder.aim` when a ray misses to hide the preview and clear the previous placement. Switching pieces or leaving build mode also cancels pending previews.
