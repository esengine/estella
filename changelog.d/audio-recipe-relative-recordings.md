---
section: Fixed
commits:
  - fix(audio): resolve recipe recordings through the asset catalog
  - fix(editor): resolve recordings from the audio recipe directory
---
**Sound and music recipes can read recordings beside their source files.** The editor and packaged runtime resolve relative recordings from the recipe's directory. When a referenced recording changes, the next runtime load uses its new samples.
