// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  dataTextureAudit.ts — textures a material reads as numbers while their
 *        settings still call them colour.
 *
 * Under the linear pipeline an sRGB texture is decoded as colour on the way in,
 * which bends a normal map and packed roughness. Which texture param holds
 * numbers is the shader's to say (`texel(data)` on its `#pragma param`), so this
 * asks every material's shader rather than guessing from names.
 */
import { reflectEsshader } from '../../../sdk/src/render/shaderReflect';
import { builtinShaderTemplate } from '../../../sdk/src/render/builtinShaders';
import { assetRefId } from '../../../sdk/src/asset/AssetRegistry';
import { builtinRefId, findDocumentAsset, resolveIndexedSiblingRef } from '../../../sdk/src/asset/documentRef';
import { DATA_TEXTURE_FIELDS } from '../../../sdk/src/asset/textureUse';
import { textureUse } from '../project/importSettings';
import { visitDocumentComponents } from './documentComponents';

export interface DataTextureAuditSource {
    /** Project paths of every `.esmaterial`. */
    materials: Iterable<string>;
    readText(path: string): Promise<string | null>;
    /** A ref as a project path: `@uuid:…` looked up, a path passed through; null if unknown. */
    resolveRef(ref: string): string | null;
    /** A texture's import settings (its `.meta` importer block). */
    importer(path: string): Record<string, unknown> | undefined;
}

export interface DataTextureFinding {
    texture: string;
    /** Every material that reads it as data, and through which param. */
    readBy: Array<{ material: string; param: string }>;
}

interface MaterialDoc { shader?: unknown; instanceOf?: unknown; properties?: Record<string, unknown> }

const withoutLeadingSlash = (p: string): string => (p.startsWith('/') ? p.slice(1) : p);

/** Every texture read as data by some material and still marked sRGB, in path order. */
export async function dataTexturesMarkedColour(src: DataTextureAuditSource): Promise<DataTextureFinding[]> {
    const materialRef = (owner: string, ref: string): string | null => {
        const resolved = resolveIndexedSiblingRef(owner, ref, candidate => src.resolveRef(candidate) !== null);
        const path = src.resolveRef(resolved);
        return path === null ? null : withoutLeadingSlash(path);
    };
    const dataParams = new Map<string, string[]>();
    const paramsOf = async (key: string): Promise<string[]> => {
        const builtin = builtinRefId(key);
        let params = dataParams.get(key);
        if (!params) {
            const source = builtin !== null
                ? builtinShaderTemplate(builtin)?.source ?? null
                : await src.readText(key);
            params = source ? reflectEsshader(source).params.filter((p) => p.texel === 'data').map((p) => p.name) : [];
            dataParams.set(key, params);
        }
        return params;
    };
    const readDoc = async (path: string): Promise<MaterialDoc | null> => {
        const text = await src.readText(path);
        if (!text) return null;
        try { return JSON.parse(text) as MaterialDoc; } catch { return null; }
    };
    const shaders = new Map<string, string | null>();
    const shaderOf = async (path: string, initial: MaterialDoc): Promise<string | null> => {
        const visited = new Set<string>();
        let owner = path;
        let shader: string | null = null;
        while (!visited.has(owner)) {
            const known = shaders.get(owner);
            if (known !== undefined) { shader = known; break; }
            visited.add(owner);
            const doc = owner === path ? initial : await readDoc(owner);
            if (!doc) break;
            // Instances ignore their own shader field and inherit the root's.
            if (typeof doc.instanceOf === 'string' && doc.instanceOf) {
                const parent = materialRef(owner, doc.instanceOf);
                if (parent === null) break;
                owner = parent;
                continue;
            }
            if (typeof doc.shader === 'string' && doc.shader) {
                shader = builtinRefId(doc.shader) !== null ? doc.shader : materialRef(owner, doc.shader);
            }
            break;
        }
        for (const material of visited) shaders.set(material, shader);
        return shader;
    };

    const found = new Map<string, DataTextureFinding>();
    for (const materialPath of src.materials) {
        const doc = await readDoc(materialPath);
        if (!doc) continue;
        const shader = await shaderOf(materialPath, doc);
        if (!shader) continue;
        for (const param of await paramsOf(shader)) {
            const value = doc.properties?.[param];
            if (typeof value !== 'string') continue;
            const path = materialRef(materialPath, value);
            if (!path) continue;
            if (src.importer(path)?.sRGB === false) continue;
            const finding = found.get(path) ?? { texture: path, readBy: [] };
            finding.readBy.push({ material: materialPath, param });
            found.set(path, finding);
        }
    }
    return [...found.values()].sort((a, b) => a.texture.localeCompare(b.texture));
}

export interface NumberTextureAuditSource {
    /** Project paths of every scene and prefab. */
    documents: Iterable<string>;
    readText(path: string): Promise<string | null>;
    resolveRef(ref: string): string | null;
    importer(path: string): Record<string, unknown> | undefined;
}

export interface NumberTextureFinding {
    texture: string;
    /** Every component field that reads it as numbers. */
    readBy: Array<{ document: string; component: string; field: string }>;
}

/**
 * Every texture a component reads as numbers (DATA_TEXTURE_FIELDS: a Terrain's heightmap) whose Use is still Colour, in path
 * order. A build caps such a texture at its Max Size and takes a picture's liberties with it; marked Data it keeps its samples.
 */
export async function numberTexturesMarkedColour(src: NumberTextureAuditSource): Promise<NumberTextureFinding[]> {
    const found = new Map<string, NumberTextureFinding['readBy']>();
    const exactPath = (candidate: string): string | undefined => {
        const path = src.resolveRef(candidate);
        // The resolver can strip a URL suffix itself. Check literal indexed paths first,
        // so a project fallback cannot hide an exact filename beside the document.
        if (path !== null && withoutLeadingSlash(path) === candidate) return candidate;
    };
    for (const document of src.documents) {
        const text = await src.readText(document);
        if (text === null) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { continue; }
        visitDocumentComponents(parsed, (component, fields) => {
            if (!Object.hasOwn(DATA_TEXTURE_FIELDS, component)) return;
            for (const field of DATA_TEXTURE_FIELDS[component]!) {
                const ref = fields?.[field];
                if (typeof ref !== 'string' || !ref) continue;
                const path = assetRefId(ref) === null ? findDocumentAsset(document, ref, exactPath) : src.resolveRef(ref);
                if (!path) continue;
                const texture = withoutLeadingSlash(path);
                if (textureUse(src.importer(texture)?.use) === 'data') continue;
                const readBy = found.get(texture) ?? [];
                readBy.push({ document, component, field });
                found.set(texture, readBy);
            }
        });
    }
    return [...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([texture, readBy]) => ({ texture, readBy }));
}
