---
section: Fixed
commits:
  - "fix(render): a planet's sea seen from over it draws no far side - drawn from both sides for an eye under it, the half of the sphere facing away painted itself over the near water as the view from below, a flat bright sheet over every sea seen from above"
---
**A planet's sea looks right from above again.** Since a sea could be seen from under its surface, the far half of the sphere drew over the water nearest the camera as an opaque bright sheet, hiding the depth colour and the ground through shallow water. It now shows only while the camera is under the sea.
