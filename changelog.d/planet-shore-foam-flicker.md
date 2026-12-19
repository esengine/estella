---
section: Fixed
commits:
  - "fix(terrain): a planet's shore foam seen from high up no longer flickers as the camera moves - the white edge and the lines that run in were thinner than a pixel there, so each pixel caught them or not; they are now drawn as what a pixel holds of them"
---
**A planet's shore foam no longer flickers when the camera is high up.** Seen from a few hundred metres or more over a gentle beach, the white edge of the sea and the foam lines running in were thinner than a pixel, so they flipped on and off with every small camera move, worst in the editor's scene view while raising the camera. The foam is now filtered by how much of the shore one pixel spans: close up it looks as before, far away it becomes a steady, fainter band.
