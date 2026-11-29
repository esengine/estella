// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Normalize a path inside the project using portable separators and lexical directory segments. */
export function projectRelativePath(value: string): string | null {
  const path = value.replace(/\\/g, '/');
  if (path.startsWith('/') || /^[a-z][\w+.-]*:/i.test(path)) return null;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}
