// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { ShaderHandle } from '../render/material';
import { Material, shaderDeclaresUniform } from '../render/material';
import { getEffectDef } from './effects';
import { fusedParamName, fusedShaderSource, type EffectStage } from './effectStage';
import type { PassConfig } from './PostProcessStack';

export interface FusedPass {
    name: string;
    shader: ShaderHandle;
    members: readonly PassConfig[];
}

export type PlannedPass = PassConfig | FusedPass;

export function isFusedPass(pass: PlannedPass): pass is FusedPass {
    return 'members' in pass;
}

export class PassFusion {
    private readonly stages_ = new Map<string, EffectStage | null>();
    private readonly ready_ = new Set<ShaderHandle>();
    private readonly names_ = new Map<string, Map<string, string>>();
    private waiting_ = false;

    /** @param linked_ Whether a shader's program has linked: a fused pass waits for its own, not for every program still compiling. */
    constructor(private readonly shaders_: Map<string, ShaderHandle>, private readonly linked_: (shader: ShaderHandle) => boolean) {}

    get waiting(): boolean {
        return this.waiting_;
    }

    plan(passes: readonly PassConfig[]): PlannedPass[] {
        this.waiting_ = false;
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
        const key = `fused:${run.map((p) => p.effect).join('+')}`;
        let shader = this.shaders_.get(key);
        if (shader === undefined) {
            shader = Material.compileShader(fusedShaderSource(run.map((p) => ({ effect: p.effect!, stage: this.stageOf(p)! }))));
            this.shaders_.set(key, shader);
            this.ready_.delete(shader);
        }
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
        return { name: run.map((p) => p.name).join('+'), shader, members: run };
    }
}
