// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ios-linked-systems.test.ts
 * @brief   iOS compiles its systems INTO the app: the export hands Xcode the C
 *          and the flags, and needs no compiler of its own.
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildCompiledSystems, LINKED_AOT_MODULE } from '../src/bundle/buildCompiledSystems';
import { compileTargetFor } from '../src/project/platforms';
import { emitIosXcodeProject } from '../../build-tools/utils/iosProject.js';
import { CFLAGS } from '../../compiler/src/index';

function project(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), 'estella-aot-ios-'));
    for (const [rel, body] of Object.entries(files)) {
        const at = path.join(root, rel);
        mkdirSync(path.dirname(at), { recursive: true });
        writeFileSync(at, body);
    }
    return root;
}

const SYSTEM = `import { defineComponent, defineSystem, Query, Mut, Res, Time } from 'esengine';
export const Spin = defineComponent('Spin', { angle: 0, rate: 1 });
/**
 * @compiled
 */
export const spinSystem = defineSystem(
    [Query(Mut(Spin)), Res(Time)],
    (query, time) => { for (const [, s] of query) s.angle = s.angle + s.rate * time.delta; },
    { name: 'SpinSystem' },
);
`;

describe('iOS compiled systems', () => {
    it('are linked into the app, so the export needs no compiler', () => {
        expect(compileTargetFor('ios')).toBe('linked');
    });

    it('come back as C sources, the link unit among them, with no compiler and no module file', async () => {
        const root = project({ 'src/spin.ts': SYSTEM });
        const built = await buildCompiledSystems(root, { mode: 'release', target: 'linked', cc: null });
        expect(built.errors).toEqual([]);
        expect(built.ok).toBe(true);
        expect(built.modulePath).toBeNull();
        expect(Object.keys(built.sources!.files).sort()).toEqual([
            'estella_abi.h', 'estella_offsets.h', 'systems.c', 'systems_decl.c', 'systems_link.c',
        ]);
        expect(built.sources!.files['systems_link.c']).toContain('es_aot_register_linked');
        expect(built.sources!.flags).toEqual(CFLAGS);
        expect(built.manifest!.systems.map((s) => s.name)).toEqual(['SpinSystem']);
        expect(LINKED_AOT_MODULE).toBe('@linked');
    });

    it('join the Xcode project as sources compiled with the contract flags, not as resources', async () => {
        const out = mkdtempSync(path.join(tmpdir(), 'estella-ios-project-'));
        const template = mkdtempSync(path.join(tmpdir(), 'estella-ios-template-'));
        mkdirSync(path.join(template, 'Estella.xcframework'), { recursive: true });
        writeFileSync(path.join(template, 'main.m'), 'int main(void) { return 0; }\n');
        writeFileSync(path.join(template, 'Info.plist.in'), '<plist>@APP_NAME@ @ORIENTATIONS@</plist>\n');
        writeFileSync(path.join(template, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        writeFileSync(path.join(out, 'game.config.json'), '{}\n');
        const projectDir = await emitIosXcodeProject(out,
            { id: 'com.example.spin', name: 'Spin', version: '1.0', versionCode: 1, orientation: 'portrait' },
            {
                xcframework: path.join(template, 'Estella.xcframework'), mainM: path.join(template, 'main.m'),
                infoPlistIn: path.join(template, 'Info.plist.in'), icon: path.join(template, 'icon.png'),
            },
            undefined, undefined,
            { files: { 'systems.c': '/* c */\n', 'systems_link.c': '/* link */\n', 'estella_abi.h': '/* h */\n' }, flags: ['-O2', '-ffp-contract=off'] });
        expect(readFileSync(path.join(out, 'Systems', 'systems_link.c'), 'utf8')).toBe('/* link */\n');
        const pbx = readFileSync(path.join(projectDir, 'project.pbxproj'), 'utf8');
        // Compiled, each .c with the flags; the header only referenced.
        expect(pbx).toMatch(/fileRef = \w+; settings = \{COMPILER_FLAGS = "-O2 -ffp-contract=off"; \}; \};/);
        expect(pbx.match(/COMPILER_FLAGS/g)).toHaveLength(2);
        expect(pbx).toContain('/* systems_link.c */,');
        expect(pbx).toContain('lastKnownFileType = sourcecode.c.h; path = estella_abi.h;');
        // The folder is source, never a bundle resource.
        expect(pbx).not.toMatch(/path = Systems; sourceTree = "<group>"; \};\s*$/m);
        expect(pbx).toContain('path = Systems;');
        expect(pbx).not.toContain('lastKnownFileType = folder; path = Systems;');
    });
});
