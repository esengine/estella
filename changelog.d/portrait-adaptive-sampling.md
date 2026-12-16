---
section: Fixed
commits:
  - "fix(modeling): a portrait places its rows and the face's columns where the surface turns, by error equidistribution - the tip and wings of the nose, the lips and the chin drew as polylines and shaded as creases"
---
**A portrait's nose no longer shades as a crease.** The rows of a `portrait` head and the columns across its face were at
fixed spacings, so fast turns (the tip and wings of the nose, the lips, the chin) were drawn as a few flat faces and lit in
bands. Rows and columns are now placed by error equidistribution: each takes an equal share of the old spacing plus the
angle the surface turns there, so turns get more faces and flat cheeks fewer, for about 7% more triangles.
