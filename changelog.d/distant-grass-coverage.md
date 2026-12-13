---
section: Fixed
commits:
  - "fix(foliage): a blade thinner than a pixel at its tip and wider at its root is drawn with its true coverage again - the vertex clamped the share it hands the fragment, so the blend across the blade made distant meadows fainter than they are"
---
**Distant grass is as dense as it should be again.** A blade whose root is wider than a pixel and whose tip is thinner was drawn fainter along its whole length, so a meadow seen from far off, or in a wide orthographic view, showed more ground than grass.
