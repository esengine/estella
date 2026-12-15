---
section: Fixed
commits:
  - fix(render): keep sky coverage through full-screen colour grading
---
**Screen colour grading preserves antialiased silhouettes against bright skies.** When one camera fills the screen at native resolution, compatible screen effects can now grade the sky and foreground separately before the output curve combines them. This prevents bright fringes along dark edges. Split views and scaled output keep their existing composition path.
