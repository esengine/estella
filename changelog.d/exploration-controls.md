---
section: Added
commits:
  - feat(gameplay): support camera-facing movement and screen-space touch controls
---
**Third-person characters can keep facing the camera heading while standing still, strafing or backing up.** Set `faceCameraForward` on the controller and bind virtual movement and sprint inputs for touch play. Over-screen drawing now accepts `screenSpace` for controls positioned in viewport pixels. Interactive plants retain their visuals, and runtime probes can optionally report the ground height below a joint.
