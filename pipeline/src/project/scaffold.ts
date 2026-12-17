// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  scaffold.ts
 * @brief Creates a project from a template and writes the files every project gets.
 *
 * Shared by the editor's New Project gallery and the CLI's `create`. Scaffold files are generated rather than kept in
 * each template so they cannot drift. `package.json` lets `npm install <lib>` work, since esbuild resolves from the
 * project's `node_modules`.
 */
import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_MANIFEST_FILE, isTransientProjectPath, parseManifest, type TemplateEntry } from './format';

/** An npm-legal package name from a project's display name; never empty. */
export function npmPackageName(displayName: string): string {
    const slug = displayName
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[._-]+/, '')
        .replace(/[._-]+$/, '')
        .slice(0, 214);
    return slug || 'estella-game';
}

export const PROJECT_GITIGNORE = `node_modules/

# Export output — the Package dialog writes dist-<platform>/ per target.
dist/
dist-*/

# Editor-managed staging: the SDK types mirror, the play-realm build and the
# workspace are regenerated every time the editor opens the project. What the
# project itself keeps there (its plugins and packaging profiles) is versioned
# with it, so only the generated parts are left out.
.esengine/*
!.esengine/plugins/
.esengine/plugins/.types/
!.esengine/platforms/

.vscode/
.idea/
.DS_Store
Thumbs.db
`;

/** What an AI agent working in the project reads first; kept to what is true of any project. */
export const PROJECT_AGENTS_MD = `# Working on this project

This is a game made with the Estella engine: \`project.esproject\` is its manifest, \`assets/\` its scenes, prefabs and
art, \`src/\` its TypeScript.

- Work through the Estella editor's MCP tools. If you have none, ask the person to open the project in the editor and use
  *Window > Connect AI Tools...*, with the permission on *Can edit*.
- Before the first change, read the \`estella-workflow\` skill, then the one for the work: \`estella-first-game\` (a whole
  small game to copy, 2D and 3D), \`estella-2d-gameplay\`, \`estella-3d-gameplay\`, \`estella-screen-ui\`. If they are not
  among your own skills, the \`skill_guide\` tool reads them and lists the rest.
- Change scenes and prefabs with the tools, not by editing their files.
- Components are declared in \`src/components.ts\`; systems are registered in \`src/main.ts\`. Game code imports from
  \`esengine\`, not from three.js or another engine.
- Done means \`save_scene\`, then \`verify\` passing, then one look at the game with \`screenshot\`.
`;

/** Claude Code reads its own instruction file; this one points it at AGENTS.md. */
const PROJECT_CLAUDE_MD = '@AGENTS.md\n';

/** Write the scaffold into an existing project directory. Existing files are left alone, so it is idempotent. */
export async function scaffoldProjectFiles(dest: string, name: string): Promise<void> {
    const packageJson = path.join(dest, 'package.json');
    if (!existsSync(packageJson)) {
        // `private` blocks an accidental `npm publish`; `type: module` matches the tsconfig's ESM.
        await writeFile(packageJson, `${JSON.stringify({
            name: npmPackageName(name),
            version: '0.0.0',
            private: true,
            type: 'module',
        }, null, 2)}\n`);
    }
    const gitignore = path.join(dest, '.gitignore');
    if (!existsSync(gitignore)) await writeFile(gitignore, PROJECT_GITIGNORE);
    const agents = path.join(dest, 'AGENTS.md');
    if (!existsSync(agents)) await writeFile(agents, PROJECT_AGENTS_MD);
    const claude = path.join(dest, 'CLAUDE.md');
    if (!existsSync(claude)) await writeFile(claude, PROJECT_CLAUDE_MD);
}

/** A directory of templates and the gallery group its entries belong to. */
export interface TemplateRoot {
    root: string;
    kind: TemplateEntry['kind'];
}

/**
 * Every project directly under the roots, in the roots' order; an earlier root's name wins, so an example never shadows a
 * starter. An unreadable manifest is listed by its folder's name.
 */
export async function listTemplates(roots: readonly TemplateRoot[]): Promise<TemplateEntry[]> {
    const out: TemplateEntry[] = [];
    const seen = new Set<string>();
    for (const { root, kind } of roots) {
        if (!existsSync(root)) continue;
        for (const entry of await readdir(root, { withFileTypes: true })) {
            if (!entry.isDirectory() || seen.has(entry.name)) continue;
            const dir = path.join(root, entry.name);
            if (!existsSync(path.join(dir, PROJECT_MANIFEST_FILE))) continue;
            seen.add(entry.name);
            let name = entry.name, description: string | undefined, tag: string | undefined;
            try {
                const m = parseManifest(JSON.parse(await readFile(path.join(dir, PROJECT_MANIFEST_FILE), 'utf8')));
                name = m.name;
                description = m.description;
                tag = m.tag;
            } catch {
                // listed by its folder's name
            }
            out.push({ name, dir, kind, description, tag });
        }
    }
    return out;
}

/**
 * Copies a template to `<location>/<name>` without transient state, stamps the manifest with `displayName` and writes the
 * scaffold; returns the new root.
 */
export async function createFromTemplate(templateDir: string, location: string, name: string, displayName = name): Promise<string> {
    const dest = path.join(location, name);
    if (existsSync(dest)) throw new Error(`a folder already exists at ${dest}`);
    await cp(templateDir, dest, {
        recursive: true,
        filter: (src) => !isTransientProjectPath(path.relative(templateDir, src)),
    });
    const manifestPath = path.join(dest, PROJECT_MANIFEST_FILE);
    const m = parseManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
    m.name = displayName;
    await writeFile(manifestPath, `${JSON.stringify(m, null, 2)}\n`);
    await scaffoldProjectFiles(dest, displayName);
    return dest;
}
