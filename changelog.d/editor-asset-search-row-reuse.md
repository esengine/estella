---
section: Changed
commits:
  - perf(editor): reuse asset picker rows while searching
---
**Search large asset pickers with less rendering work.** List and thumbnail views reuse the captions and pictures of assets that still match as the query changes.
