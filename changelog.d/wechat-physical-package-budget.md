---
section: Fixed
commits:
  - fix(export): count retained CDN files in WeChat package budgets
---
**WeChat package budgets count files in the upload directory.** Remote assets count toward the main package until the export writes them to a separate CDN directory, and only declared subpackages have their own budget bucket.
