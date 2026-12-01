---
section: Fixed
commits:
  - fix(native): the Android manifest parses as strict XML and asks for OpenGL ES, not Vulkan
---
**An exported Android Studio project builds again: its manifest no longer fails Gradle's manifest merger.** A comment in the manifest template held two hyphens in a row, which XML forbids inside a comment; the packager's own reader skipped comments without looking, so every APK built while the Android Studio project made from the same file failed at `processDebugMainManifest`. The template is fixed, and the packager now refuses such a comment as Gradle does, naming the line, so the two can no longer disagree. The manifest also stops requiring Vulkan, which hid a game from phones without it in Google Play: it asks for OpenGL ES 3.0, which every supported phone has, and the host draws through it where Vulkan is missing or slow. Reported in esengine/estella#248.
