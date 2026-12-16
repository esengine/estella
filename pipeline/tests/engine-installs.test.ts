// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  What a package installs on a lean engine entry.
 *
 * The failure this guards is silent by construction: a package whose page can
 * resolve a subsystem but whose code never imports it boots, draws, and is
 * simply missing physics. No test of the engine sees it, because the engine is
 * fine — it was never installed.
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_PHYSICS3D_WORLD, declaresPhysics3DWorld, getAllEffectDefs } from 'esengine';
import { engineInstalls, forcedSideModules, moduleChoices, moduleForAsset } from '../src/bundle/engineInstalls';
import { ENGINE_MODULES, ESENGINE_SUBPATHS, NOT_A_MODULE } from '../src/bundle/engineSubpaths';
import { POST_PROCESS_EFFECT_GROUP, SHADER_SUBSYSTEM, SUBSYSTEM_COMPONENTS, SUBSYSTEM_INSTALL, type Subsystem } from '../src/project/targetSupport';

describe('the engine modules a package installs', () => {
    it('takes a subsystem from the components its content authored', () => {
        expect(engineInstalls({ subsystems: ['tilemap', 'ai'] }))
            .toEqual({ lean: true, subpaths: ['esengine/ai', 'esengine/tilemap'], refused: [] });
    });

    it('takes terrain and foliage from their components, so a game with neither carries neither', () => {
        expect(engineInstalls({ subsystems: ['terrain', 'foliage'] }).subpaths)
            .toEqual(['esengine/foliage', 'esengine/terrain']);
        expect(engineInstalls({ subsystems: ['particles'] }).subpaths).toEqual([]);
    });

    it('takes water from a WaterBody, so a game without one carries none', () => {
        expect(engineInstalls({ subsystems: ['water'] }).subpaths).toEqual(['esengine/water']);
    });

    it('takes the module of a built-in shader from the material that names it, with no component in a scene to say so', async () => {
        const { collectSubsystems } = await import('../src/project/targetSupport');
        const material = (shader: string) => ({ version: '1.0', type: 'material', shader, properties: {} });
        expect([...collectSubsystems(material('builtin:water'))]).toEqual(['water']);
        expect([...collectSubsystems(material('builtin:underwater'))]).toEqual(['water']);
        expect([...collectSubsystems(material('builtin:terrain-layers'))]).toEqual(['terrain']);
        expect([...collectSubsystems(material('builtin:terrain'))]).toEqual(['terrain']);
        expect([...collectSubsystems(material('builtin:foliage'))]).toEqual(['foliage']);
        for (const id of ['hair', 'skin', 'eye']) expect([...collectSubsystems(material(`builtin:${id}`))]).toEqual(['characterShaders']);
        // A core shader and a project's own shader carry nothing extra.
        expect([...collectSubsystems(material('builtin:model'))]).toEqual([]);
        expect([...collectSubsystems(material('assets/shaders/custom.esshader'))]).toEqual([]);
        expect(engineInstalls({ subsystems: ['characterShaders'] }).subpaths).toEqual(['esengine/character-shaders']);
    });

    it('takes the imported-scene runtime from what a glTF scene writes, so a game without one carries none', () => {
        expect(engineInstalls({ subsystems: ['importedScene'] }).subpaths).toEqual(['esengine/imported-scene']);
    });

    it('takes the animator graph and grip poses from an Animator or a controller asset, so a 2D game carries none', () => {
        expect(engineInstalls({ subsystems: ['skeletalAnimation'] }).subpaths).toEqual(['esengine/skeletal-animation']);
        expect(engineInstalls({ assetPaths: ['assets/hero.esanimator'] }).subpaths).toEqual(['esengine/skeletal-animation']);
        expect(engineInstalls({ assetPaths: ['assets/hero.esavatar'] }).subpaths).toEqual(['esengine/skeletal-animation']);
        expect(engineInstalls({ assetPaths: ['assets/hero.esanim'] }).subpaths).toEqual([]);
    });

    it('takes splines from a Spline, so a game without one carries none', () => {
        expect(engineInstalls({ subsystems: ['spline'] }).subpaths).toEqual(['esengine/spline']);
    });

    it('takes the effect groups a post-process volume names, and none for a volume with no effects', async () => {
        const { collectSubsystems } = await import('../src/project/targetSupport');
        const volume = (types: string[]) => ({ entities: [{ components: [{ type: 'PostProcessVolume', data: { effects: types.map((type) => ({ type })) } }] }] });
        expect([...collectSubsystems(volume(['bloom', 'ssao', 'skyAtmosphere']))].sort())
            .toEqual(['fxAtmosphere', 'fxBasic', 'fxLighting', 'postprocess']);
        expect([...collectSubsystems(volume([]))]).toEqual(['postprocess']);
        expect(engineInstalls({ subsystems: ['fxBasic', 'fxLighting'] }).subpaths).toEqual(['esengine/fx-basic', 'esengine/fx-lighting']);
        expect([...collectSubsystems({ components: [{ type: 'Weather', data: {} }] })]).toEqual(['fxAtmosphere']);
    });

    it('installs lighting shaders for a scene that only authors local-light fog', async () => {
        const { collectSubsystems } = await import('../src/project/targetSupport');
        const subsystems = collectSubsystems({
            entities: [{ components: [{ type: 'PostProcessVolume', data: { effects: [{ type: 'froxelFog' }] } }] }],
        });
        expect(engineInstalls({ subsystems: [...subsystems] }).subpaths).toEqual(['esengine/fx-lighting']);
    });

    it('carries AgX and its tables only for a volume that names agx, not for the other colour effects', async () => {
        const { collectSubsystems } = await import('../src/project/targetSupport');
        const volume = (types: string[]) => ({ entities: [{ components: [{ type: 'PostProcessVolume', data: { effects: types.map((type) => ({ type })) } }] }] });
        expect([...collectSubsystems(volume(['bloom', 'vignette', 'colorGrade']))].sort()).toEqual(['fxBasic', 'postprocess']);
        expect([...collectSubsystems(volume(['agx']))].sort()).toEqual(['fxAgx', 'postprocess']);
        expect(engineInstalls({ subsystems: ['fxBasic', 'fxAgx'] }).subpaths).toEqual(['esengine/fx-agx', 'esengine/fx-basic']);
    });

    it('uses the same effect vocabulary for prefab property overrides as for volume components', async () => {
        const { collectSubsystems } = await import('../src/project/targetSupport');
        const effects = [{ type: 'bloom' }, { type: 'customEffect' }, { type: 'constructor' }];
        const override = (componentType: string, propertyName: string) => ({
            prefabEntityId: 'nested/volume', type: 'property', componentType, propertyName, value: effects,
        });
        expect([...collectSubsystems({ overrides: [override('PostProcessVolume', 'effects')] })].sort()).toEqual(['fxBasic', 'postprocess']);
        expect([...collectSubsystems({ overrides: [override('CustomComponent', 'effects'), override('PostProcessVolume', 'other')] })]).toEqual([]);
    });

    it('takes timelines from a TimelinePlayer or from the .estimeline it plays', () => {
        expect(engineInstalls({ subsystems: ['timeline'] }).subpaths).toEqual(['esengine/timeline']);
        expect(engineInstalls({ assetPaths: ['assets/cutscenes/Intro.estimeline'] }).subpaths).toEqual(['esengine/timeline']);
    });

    it('takes one a document names by asset rather than by component', () => {
        // Nothing in a scene says "script graph"; the .esgraph it references does.
        expect(engineInstalls({ assetPaths: ['assets/logic/Door.esgraph'] }).subpaths)
            .toEqual(['esengine/logic']);
    });

    it('takes one whose evidence is the wasm it pulls in', () => {
        expect(engineInstalls({ sideModuleIds: ['physics', 'spine:4.2'] }).subpaths)
            .toEqual(['esengine/physics', 'esengine/spine']);
    });

    it('takes the word of the game\'s own scripts, which no content mentions', () => {
        expect(engineInstalls({ scriptImports: ['esengine/replication'] }).subpaths)
            .toEqual(['esengine/replication']);
    });

    it('ignores a specifier the SDK does not publish', () => {
        expect(engineInstalls({ scriptImports: ['esengine/nope', 'lodash'] }).subpaths).toEqual([]);
    });

    it('asks for nothing when everything in use is in the base entry', () => {
        expect(engineInstalls({ subsystems: ['text', 'particles', 'postprocess'] }))
            .toEqual({ lean: true, subpaths: [], refused: [] });
    });

    // Video has no subpath to install it, so a project with video cannot be lean
    // — and the whole entry carries everything, which is why the list stops
    // mattering rather than having to be completed.
    it('gives up on a lean entry when something in use has no subpath', () => {
        expect(engineInstalls({ subsystems: ['video', 'tilemap'] }).lean).toBe(false);
    });

    it('says nothing twice, however many kinds of evidence name it', () => {
        expect(engineInstalls({
            subsystems: ['ai'], assetPaths: ['a.esbt'], scriptImports: ['esengine/ai'],
        }).subpaths).toEqual(['esengine/ai']);
    });
});

/**
 * A subpath nothing can point at is one a package never installs, and the
 * symptom is a subsystem that silently does nothing in an exported game. So
 * every published subpath owes an answer here — including the two that are not
 * subsystems at all, which say so by name.
 */
describe('every subpath the SDK publishes', () => {
    /** Not subsystems: the engine module every target loads, and a platform
     *  adapter an entry picks rather than content asking for it. */
    const NOT_A_SUBSYSTEM = NOT_A_MODULE;

    it('is named by something a project can be evidence of', () => {
        const installable = new Set<string>();
        for (const install of Object.values(SUBSYSTEM_INSTALL)) {
            if (install !== 'base' && install !== 'whole-entry') installable.add(install);
        }
        // The two tables engineInstalls keeps for evidence content does not carry
        // as a component — asked through it, so this cannot read a stale copy.
        for (const ext of ['.esgraph', '.esfsm', '.esbt', '.esimage', '.essound', '.esmusic']) {
            for (const s of engineInstalls({ assetPaths: [`x${ext}`] }).subpaths) installable.add(s);
        }
        for (const id of ['physics', 'physics3d', 'dragonbones', 'spine:4.2']) {
            for (const s of engineInstalls({ sideModuleIds: [id] }).subpaths) installable.add(s);
        }
        const orphans = Object.keys(ESENGINE_SUBPATHS)
            .filter((s) => !NOT_A_SUBSYSTEM.has(s) && !installable.has(s));
        expect(orphans).toEqual([]);
    });

    it('that a subsystem names is one the SDK actually publishes', () => {
        const unpublished = (Object.entries(SUBSYSTEM_INSTALL) as [Subsystem, string][])
            .filter(([, install]) => install !== 'base' && install !== 'whole-entry')
            .filter(([, install]) => !(install in ESENGINE_SUBPATHS))
            .map(([subsystem]) => subsystem);
        expect(unpublished).toEqual([]);
    });
});

/**
 * What a project SAYS, against what the build detects. Detection is right about
 * almost everything, so these two exist for what it cannot see: a module only a
 * script reaches, and a module a build must not carry whatever the content says.
 */
describe('a project that overrides what the build detected', () => {
    it('installs one nothing detected, which is what `include` is for', () => {
        const plan = engineInstalls({ choices: { 'esengine/physics': 'include' } });
        expect(plan.subpaths).toEqual(['esengine/physics']);
        expect(plan.refused).toEqual([]);
    });

    it('ignores an `include` for a module the SDK does not publish', () => {
        expect(engineInstalls({ choices: { 'esengine/nope': 'include' } }).subpaths).toEqual([]);
    });

    it('leaves out one it excluded that nothing uses', () => {
        expect(engineInstalls({
            subsystems: ['tilemap'], choices: { 'esengine/ai': 'exclude' },
        })).toMatchObject({ subpaths: ['esengine/tilemap'], refused: [] });
    });

    // The half that matters: a package missing the subsystem its own scene needs
    // boots, draws, and is simply wrong — so the export has to refuse instead.
    it('refuses one it excluded that the content uses, naming what said so', () => {
        const plan = engineInstalls({
            subsystems: ['tilemap'], choices: { 'esengine/tilemap': 'exclude' },
        });
        expect(plan.subpaths).toEqual([]);
        expect(plan.refused).toEqual([
            { specifier: 'esengine/tilemap', evidence: 'a tilemap component in the content' },
        ]);
    });

    it('names the asset that argues with an exclusion, not the module', () => {
        expect(engineInstalls({
            assetPaths: ['assets/logic/Door.esgraph'], choices: { 'esengine/logic': 'exclude' },
        }).refused[0]).toEqual({ specifier: 'esengine/logic', evidence: 'assets/logic/Door.esgraph' });
    });

    it('names the script that argues with one', () => {
        expect(engineInstalls({
            scriptImports: ['esengine/replication'], choices: { 'esengine/replication': 'exclude' },
        }).refused[0].evidence).toContain('a project script imports');
    });
});

/**
 * The settings page answers "does this ship?" before a build exists, so it reads
 * the same tables the build does. It once read only the component one, and said
 * "not used" about a module the package carried.
 */
describe('the asset evidence the settings page attributes', () => {
    it('installs exactly what the build installs, for anything it is asked about', () => {
        for (const path of ['a/Door.esgraph', 'b.esfsm', 'c.esbt', 'hero.png', 'README', 'x.ESGRAPH']) {
            const table = moduleForAsset(path);
            expect(engineInstalls({ assetPaths: [path] }).subpaths)
                .toEqual(table ? [table] : []);
        }
    });
});

describe('what a project said, read off its manifest', () => {
    it('is empty when it said nothing', () => {
        expect(moduleChoices(undefined)).toEqual({});
        expect(moduleChoices({})).toEqual({});
    });

    // physics.enabled was this for one module, and older projects still carry it.
    it('reads the older physics.enabled as an include', () => {
        expect(moduleChoices({ physics: { enabled: true } }))
            .toEqual({ 'esengine/physics': 'include' });
    });

    it('lets the module a project last edited win over the older field', () => {
        expect(moduleChoices({
            physics: { enabled: true }, modules: { 'esengine/physics': 'exclude' },
        })).toEqual({ 'esengine/physics': 'exclude' });
    });

    it('says nothing for physics.enabled false — off is the default, not a refusal', () => {
        expect(moduleChoices({ physics: { enabled: false } })).toEqual({});
    });

    // The runtime makes a 3D world in every scene of such a project, for bodies only a script spawns.
    it('reads a 3D world set out in the project as an include, by the rule the runtime installs it by', () => {
        const world3d = { gravity: { x: 0, y: -3.7, z: 0 } };
        expect(declaresPhysics3DWorld(world3d)).toBe(true);
        expect(moduleChoices({ physics: { world3d } })).toEqual({ 'esengine/physics3d': 'include' });
        expect(forcedSideModules(moduleChoices({ physics: { world3d } }))).toEqual(['physics3d']);
    });

    it('does not read the scene unit alone as asking for a 3D world: it also scales projects that simulate nothing', () => {
        const world3d = { unitsPerMeter: 1 };
        expect(declaresPhysics3DWorld(world3d)).toBe(false);
        expect(moduleChoices({ physics: { world3d } })).toEqual({});
        expect(declaresPhysics3DWorld({ ...DEFAULT_PHYSICS3D_WORLD })).toBe(false);
    });

    it('lets an exclusion of the 3D module stand over a world the project sets out', () => {
        expect(moduleChoices({
            physics: { world3d: { maxBodies: 4096 } }, modules: { 'esengine/physics3d': 'exclude' },
        })).toEqual({ 'esengine/physics3d': 'exclude' });
    });
});

/**
 * A module a project can refuse has to be one the build can SEE being used.
 *
 * The refusal is enforced by detection, so a module with no authored vocabulary
 * would be excluded silently and ship a package missing it — the outcome the
 * refusal exists to prevent. Three modules were in that state.
 */
describe('every module a project can refuse', () => {
    it('has authored vocabulary the build can detect it by', () => {
        const byComponent = new Set(
            (Object.entries(SUBSYSTEM_INSTALL) as [Subsystem, string][])
                .filter(([s, install]) => install.startsWith('esengine/')
                    && SUBSYSTEM_COMPONENTS[s].length > 0)
                .map(([, install]) => install),
        );
        // Detection also reads asset extensions, which is how a script graph is
        // found; asked through engineInstalls so this cannot read a stale copy.
        for (const ext of ['.esgraph', '.esfsm', '.esbt', '.esimage', '.essound', '.esmusic']) {
            for (const s of engineInstalls({ assetPaths: [`x${ext}`] }).subpaths) byComponent.add(s);
        }
        // …and a post-process effect group is found by the effects a volume names.
        for (const group of Object.values(POST_PROCESS_EFFECT_GROUP)) byComponent.add(SUBSYSTEM_INSTALL[group]);
        // …and a module that ships built-in shaders is found by the materials that name them.
        for (const shader of Object.values(SHADER_SUBSYSTEM)) byComponent.add(SUBSYSTEM_INSTALL[shader]);
        expect(ENGINE_MODULES.filter((m) => !byComponent.has(m))).toEqual([]);
    });
});

describe('the group each post-process effect is found by', () => {
    it('names every effect that compiles shaders of its own, so a scene using one alone still carries them', () => {
        const compiled = getAllEffectDefs().filter((def) => def.factory !== undefined || (def.multiPass?.length ?? 0) > 0).map((def) => def.type);
        expect(compiled.length).toBeGreaterThan(30);
        expect(compiled.filter((type) => POST_PROCESS_EFFECT_GROUP[type] === undefined)).toEqual([]);
    });
});

/**
 * One target's limits are not another's. A playable ad has a size cap a web
 * build does not, so refusing 3D physics there must not refuse it everywhere —
 * and forcing a module in for one target must not force it into the rest.
 */
describe('a project that answers differently per target', () => {
    const project = { modules: { 'esengine/physics3d': 'include' } } as const;

    it('uses the project-wide answer when the target said nothing', () => {
        expect(moduleChoices(project)).toEqual({ 'esengine/physics3d': 'include' });
    });

    it('lets a target overrule the project for itself', () => {
        expect(moduleChoices(project, { 'esengine/physics3d': 'exclude' }))
            .toEqual({ 'esengine/physics3d': 'exclude' });
    });

    it('leaves the modules that target did not mention alone', () => {
        expect(moduleChoices(
            { modules: { 'esengine/ai': 'exclude', 'esengine/physics3d': 'include' } },
            { 'esengine/physics3d': 'exclude' },
        )).toEqual({ 'esengine/ai': 'exclude', 'esengine/physics3d': 'exclude' });
    });

    it('refuses on the target that excluded it and builds on the one that did not', () => {
        const used = { subsystems: ['physics3d'] } as const;
        expect(engineInstalls({ ...used, choices: moduleChoices(project) }).refused).toEqual([]);
        expect(engineInstalls({ ...used, choices: moduleChoices(project, { 'esengine/physics3d': 'exclude' }) })
            .refused.map((r) => r.specifier)).toEqual(['esengine/physics3d']);
    });
});

/**
 * A module only a script reaches leaves no trace for the WASM scan either, so
 * `include` has to name it there too — otherwise a project that spawns bodies
 * from code ships the solver's JS and no binary to run.
 */
describe('a side module the project forced in', () => {
    it('is named for the wasm scan, not only for the JS', () => {
        expect(forcedSideModules(moduleChoices({ modules: { 'esengine/physics': 'include' } })))
            .toEqual(['physics']);
    });

    it('comes through the older physics.enabled by the same path', () => {
        expect(forcedSideModules(moduleChoices({ physics: { enabled: true } })))
            .toEqual(['physics']);
    });

    it('covers every module that has a binary of its own', () => {
        const all = { modules: {
            'esengine/physics': 'include', 'esengine/physics3d': 'include',
            'esengine/dragonbones': 'include',
        } } as const;
        expect([...forcedSideModules(moduleChoices(all))].sort())
            .toEqual(['dragonbones', 'physics', 'physics3d']);
    });

    it('names nothing for a module with no binary, or for one merely detected', () => {
        expect(forcedSideModules(moduleChoices({ modules: { 'esengine/tilemap': 'include' } }))).toEqual([]);
        expect(forcedSideModules(moduleChoices({ modules: { 'esengine/physics': 'exclude' } }))).toEqual([]);
    });
});
