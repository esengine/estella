---
section: Changed
commits:
  - "perf(postprocess): the height fog's composite at Low and Medium takes the nearest volume ray at an edge instead of marching its own, with the march left out of the program - on a Mali-G51 its registers spilled for every pixel and held Rose Abbey's frame at 1.7 s"
  - "perf(postprocess): the edgeless height fog composite reads a volume ray's length from the depth its pass kept and takes the depth tolerance from the projection - on a Mali-G51 the upsample spilled 60 bytes for every pixel, and the composite went from 0.47 s to 0.19 s"
---
**Height fog with volumetric light draws several times faster at the Low and Medium quality levels on phones.** Where an object's edge stood in front of the fog light, the height fog walked the sun's light through the fog for that pixel; the code for it made the fog's full-screen pass spill on a small phone GPU even where no pixel ran it. Low and Medium now take the fog volume's ray nearest the pixel's depth instead and leave that code out, which can leave a faint seam along an edge that the eye does not find in the examples. Those levels also read the fog volume more cheaply. On a Mali-G51 the Rose Abbey example's fog went from 1.1 s to 0.19 s a frame and the whole frame from 1.7 s to 0.82 s. High keeps walking edges; the new quality setting Fog light at edges turns it on or off at any level.
