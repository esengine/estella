// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { ShaderHandle } from '../render/material';
import { Material, shaderDeclaresUniform } from '../render/material';
import { getEffectDef } from './effects';
import { colorTableShaderSource, displayShaderSource, finishShaderSource, fusedParamName, fusedShaderSource, tableStart, type EffectStage,
    type FinishPart } from './effectStage';
import type { PassConfig } from './PostProcessStack';

export interface FusedPass {
    name: string;
    shader: ShaderHandle;
    members: readonly PassConfig[];
    /** It ends an effect of several passes, whose last one is its first member. */
    continuesEffect?: boolean;
    /** Drawn instead where the pass is the last before the display: with its colours read off a table, and the table (postprocess_setPassDisplay). */
    display?: { shader: ShaderHandle; table: ShaderHandle };
}

export type PlannedPass = PassConfig | FusedPass;

export function isFusedPass(pass: PlannedPass): pass is FusedPass {
    return 'members' in pass;
}

export class PassFusion {
    private readonly stages_ = new Map<string, EffectStage | null>();
    private readonly parts_ = new Map<string, FinishPart | null>();
    private readonly ready_ = new Set<ShaderHandle>();
    private readonly names_ = new Map<string, Map<string, string>>();
    private waiting_ = false;

    /** @param linked_ Whether a shader's program has linked: a fused pass waits for its own, not for every program still compiling. */
    constructor(private readonly shaders_: Map<string, ShaderHandle>, private readonly linked_: (shader: ShaderHandle) => boolean) {}

    get waiting(): boolean {
        return this.waiting_;
    }

    /**
     * @param onePass The quality level's `postOnePass`: the end of the chain is drawn as one pass where it can be (finish).
     * @param colorTable Its `colorTable`: that pass is also given the programs that read its colours off a table.
     */
    plan(passes: readonly PassConfig[], onePass = false, colorTable = false): PlannedPass[] {
        this.waiting_ = false;
        if (onePass) {
            const found = this.finish(passes, colorTable);
            if (found) {
                const before = this.plan(passes.slice(0, found.from));
                const waiting = this.waiting_;
                const after = this.plan(passes.slice(found.to));
                this.waiting_ ||= waiting;
                return [...before, found.pass, ...after];
            }
        }
        const out: PlannedPass[] = [];
        let run: PassConfig[] = [];
        let fullInput = true;
        let neighbours = false;
        let lastScale = 1;
        let skyLayersPossible = false;
        let runSeparatesSky = false;
        const flush = (): void => {
            const fused = run.length > 1 ? this.fuse(run) : null;
            if (fused) out.push(fused);
            else out.push(...run);
            run = [];
            neighbours = false;
        };
        for (const pass of passes) {
            const stage = this.stageOf(pass);
            const producesSkyLayers = shaderDeclaresUniform(pass.shader, 'u_skyLayers');
            if (!stage || producesSkyLayers) {
                flush();
                out.push(pass);
                lastScale = pass.scale;
                skyLayersPossible ||= producesSkyLayers;
                continue;
            }
            const separatesSky = !stage.neighbours && stage.separatesSky === true;
            // A fused shader loses layer separation as soon as it includes a merged-image stage.
            // Draw any preceding sky-aware stages first so that stage reads the composited result.
            if (skyLayersPossible && run.length > 0 && runSeparatesSky && !separatesSky) flush();
            if (stage.neighbours && (neighbours || (run.length > 0 && !fullInput))) flush();
            if (run.length === 0) {
                fullInput = lastScale === 1;
                runSeparatesSky = separatesSky;
            }
            run.push(pass);
            neighbours ||= !!stage.neighbours;
            lastScale = pass.scale;
        }
        flush();
        return out;
    }

    /**
     * The first run of an effect that adds light, stages that work on a pixel alone, and an antialiasing filter, in that order, that is worth
     * a pass of its own: two of them or more, one of the two ends among them. Not after a pass that hands on the sky apart from what stands
     * before it, which this one would merge. With a table of colours the end of the chain is worth it whatever is there: the present is part of it.
     */
    private finish(passes: readonly PassConfig[], colorTable: boolean): { from: number; to: number; pass: FusedPass } | null {
        for (let from = 0; from < passes.length; from++) {
            const effect = passes[from]!.effect;
            const owned = passes[from]!.continuesEffect && effect !== undefined;
            if (!owned && shaderDeclaresUniform(passes[from]!.shader, 'u_skyLayers') && this.partOf(passes[from]!)?.kind !== 'read') return null;
            let to = from;
            if (this.partOf(passes[to]!)?.kind === 'add') to++;
            while (to < passes.length && this.pointStage(passes[to]!)) to++;
            if (to < passes.length && this.partOf(passes[to]!)?.kind === 'read') to++;
            const members = passes.slice(from, to);
            const table = colorTable && members.length > 0 && to === passes.length;
            if (!table && (members.length < 2 || !members.some((p) => this.partOf(p)))) continue;
            const key = `finish:${members.map((p) => p.effect).join('+')}`;
            const parts = members.flatMap((p) => { const part = this.partOf(p); return part ? [{ effect: p.effect!, part }] : []; });
            const stages = members.flatMap((p) => { const stage = this.pointStage(p); return stage ? [{ effect: p.effect!, stage, values: p }] : []; });
            const shader = this.compiled(key, () => finishShaderSource(parts, stages));
            if (!shader) return null;
            const pass: FusedPass = { name: members.map((p) => p.name).join('+'), shader, members, continuesEffect: members[0]!.continuesEffect };
            if (table) {
                const at = tableStart(stages);
                const tabled = stages.slice(at).filter(({ stage }) => stage.colour);
                pass.display = {
                    shader: this.program(`display:${at}:${key}`, () => displayShaderSource(parts, stages, at)),
                    table: this.program(`table:${tabled.map((s) => s.effect).join('+')}`, () => colorTableShaderSource(tabled)),
                };
            }
            return { from, to, pass };
        }
        return null;
    }

    private partOf(pass: PassConfig): FinishPart | null {
        if (!pass.effect || pass.scale !== 1 || pass.native || pass.compute || pass.textureUniforms.size > 0) return null;
        let part = this.parts_.get(pass.effect);
        if (part === undefined) this.parts_.set(pass.effect, part = getEffectDef(pass.effect)?.finish?.() ?? null);
        return part;
    }

    private pointStage(pass: PassConfig): EffectStage | null {
        const stage = this.stageOf(pass);
        return stage && !stage.neighbours ? stage : null;
    }

    paramName(effect: string, name: string): string {
        let names = this.names_.get(effect);
        if (!names) this.names_.set(effect, names = new Map());
        let renamed = names.get(name);
        if (renamed === undefined) names.set(name, renamed = fusedParamName(effect, name));
        return renamed;
    }

    private stageOf(pass: PassConfig): EffectStage | null {
        if (!pass.effect || pass.scale !== 1 || pass.continuesEffect || pass.native || pass.textureUniforms.size > 0) return null;
        let stage = this.stages_.get(pass.effect);
        if (stage === undefined) {
            stage = getEffectDef(pass.effect)?.inline?.() ?? null;
            this.stages_.set(pass.effect, stage);
        }
        return stage;
    }

    private fuse(run: readonly PassConfig[]): FusedPass | null {
        const shader = this.compiled(`fused:${run.map((p) => p.effect).join('+')}`,
            () => fusedShaderSource(run.map((p) => ({ effect: p.effect!, stage: this.stageOf(p)! }))));
        return shader ? { name: run.map((p) => p.name).join('+'), shader, members: run } : null;
    }

    /** The program under @p key, or null until it has linked. */
    private compiled(key: string, source: () => string): ShaderHandle | null {
        const shader = this.program(key, source);
        if (!shader) return null;
        if (!this.ready_.has(shader)) {
            // Its members are drawn one by one until the program that combines them has linked. Waiting instead for the whole
            // compile queue to empty held a fused pass back for good where one program no one draws never finished linking.
            if (!this.linked_(shader)) {
                this.waiting_ = true;
                return null;
            }
            this.ready_.add(shader);
        }
        return shader;
    }

    private program(key: string, source: () => string): ShaderHandle {
        let shader = this.shaders_.get(key);
        if (shader === undefined) {
            shader = Material.compileShader(source());
            this.shaders_.set(key, shader);
            this.ready_.delete(shader);
        }
        return shader;
    }
}
