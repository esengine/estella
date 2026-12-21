---
section: Changed
commits:
  - "perf(postprocess): at Low the grade, the output curve and the display's encoding are read off a table of colours, worked out once a frame, and the present is a copy"
---
**Color Grade and the output curve cost less at Low.** At the Low level the grade, the output curve and the display's encoding are worked out once a frame for a table of 32,768 colors, and each pixel looks its color up instead of doing that arithmetic itself. Rose Abbey on a Mali-G51 draws a frame in 35 ms instead of 42 under OpenGL ES, and in 39 instead of 49 under Vulkan. It applies in linear color with an output curve (ACES or Neutral), where the effects are the last thing before the display. With ACES the colors are within 2 of 255 of the exact ones, with Neutral mostly within 5. A grade that adds saturation or sinks the blacks changes too sharply for the table and is still worked out at each pixel. The new quality setting Colors from a table (`colorTable`) turns it on or off at any level.
