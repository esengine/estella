---
section: Fixed
commits:
  - "perf(render): an asset preview no longer waits for a shader still compiling - a draw whose program the driver is still linking is left out and counted, the program goes on compiling in the background, and the picture is taken again on a later frame until nothing is left out"
---
**Selecting a model in the editor no longer stops it while the model's shaders compile.** The Details panel draws a thumbnail of what is selected, and a thumbnail used to wait for every shader it draws with: on a model of many materials whose shaders the driver was still linking, each selection held the whole editor for up to a third of a second. A preview now leaves out what is still compiling, says how much it left out (`renderer_getPreviewWaitingForPrograms`), and is drawn again a frame later until it is whole, while the shaders compile in the background. Selecting back and forth in the Bistro example kept the editor's main thread busy for 1.2 s of 3.3 s where it was busy for 10.8 s of 12.4 s, 9.3 s of them waiting on shader links.
