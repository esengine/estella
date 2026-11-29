---
section: Fixed
commits:
  - fix(editor): preserve source entity field schemas in the clipboard
---
**Pasted custom components retain their original entity reference rules.** Cross-project paste remaps the references declared in the source project and preserves ordinary numbers, including when the destination has a different definition for the same component name.
