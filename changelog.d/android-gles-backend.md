---
section: Added
commits:
  - feat(native): Android draws through OpenGL ES below Android 12
  - fix(render): dynamic resolution counts the driver's work in a present as the frame's
  - feat(editor): choose the graphics API an Android build draws through
---
**Android games draw through OpenGL ES on phones below Android 12, where the Vulkan path cost a light game its 60 fps.** The Vulkan drivers of phones that shipped before Android 12 (an Adreno 512 on Android 10, for one) build the frame's GPU commands on the game's own thread, beside Dawn and the game's systems; the same 2D game held 60 fps through OpenGL ES on a phone where Vulkan gave it 45. The native host now has two graphics backends behind one seam, Dawn and the engine's GLES device through EGL, picks OpenGL ES below Android 12 and Vulkan from 12 on, and falls back to the other when the one it picked cannot start. Project Settings → Packaging → Android → Graphics API sets it for every phone, and `adb shell setprop debug.estella.graphics gles` (or `webgpu`) tries one build both ways on a test device. On the GLES path images are no longer uploaded upside down, a captured frame is read before the swap, and readbacks no longer stall the frame. Dynamic resolution also counts the CPU time a driver spends inside the present as the frame's own: before, a frame held up by that work looked like one held up by the GPU, and the render scale was lowered to fractional values that only added a full-screen upscale. Reported in esengine/estella#247.
