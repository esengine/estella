---
section: Fixed
commits:
  - "fix(flipbook): the viewport preview writes a frame's whole image rect, so a sprite that carried a cut image draws the frame whole"
---
**A flipbook previewed in the viewport draws each frame over the sprite's whole box.** A sprite whose image had been packed without its empty border kept that smaller rectangle while its animation previewed, so the frames were drawn squeezed into it; the preview now sets the rectangle to the whole box and puts the sprite's own back when it stops.
