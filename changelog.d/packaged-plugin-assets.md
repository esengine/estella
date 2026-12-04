---
section: Fixed
commits:
  - fix(runtime): install packaged assets before project plugins
---
**Project plugins can use packaged assets during startup.** Their build callbacks receive the same asset loaders, catalog and manifest that scenes use, so asset references and custom loaders stay valid when the first scene opens.
