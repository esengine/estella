---
section: Fixed
commits:
  - fix(foliage): orient mesh plant heads in orthographic views
---
**Flower heads respond to camera-facing settings in orthographic views.** Their orientation follows the view direction, and zoom determines the strength of the turn so backing away along the same view ray keeps their pose.
