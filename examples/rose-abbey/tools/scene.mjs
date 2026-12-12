// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Mesh, sin, cos, sub, rand } from './masonry.mjs';

const { PNG } = createRequire(new URL('../../../pipeline/package.json', import.meta.url))('pngjs');
const root = fileURLToPath(new URL('../', import.meta.url));
const entities = [];
const json = value => JSON.stringify(value, null, 2) + '\n';
function asset(name, type, bytes, importer = {}) {
    const file = path.join(root, 'assets', name);
    mkdirSync(path.dirname(file), {recursive:true});
    writeFileSync(file, bytes);
    const sidecar = file + '.meta';
    const uuid = existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, 'utf8')).uuid : randomUUID();
    writeFileSync(sidecar, json({uuid, version:'2.0', type, importer}));
    return '@uuid:' + uuid;
}

export const vec = ([x,y,z]) => ({x,y,z});
const cm = p => vec(p.map(v => 100*v));
const rgba = ([r,g,b,a=1]) => ({r,g,b,a});
const rotation = (yaw, pitch = 0) => ({
    x: sin(pitch/2)*cos(yaw/2), y: sin(yaw/2)*cos(pitch/2),
    z: -sin(pitch/2)*sin(yaw/2), w: cos(yaw/2)*cos(pitch/2),
});
const aim = ([x,y,z]) => rotation(Math.atan2(-x,-z), Math.atan2(y,Math.hypot(x,z)));
const node = (name, parent, transform, ...components) => {
    const id = entities.length;
    entities.push({id, name, parent, children:[], visible:true, components:[{type:'Transform',data:transform}, ...components]});
    if (parent !== null) entities[parent].children.push(id);
    return id;
};
export function group(name, parent = null, p = [0,0,0], yaw = 0) {
    return node(name, parent, {position:cm(p), rotation:rotation(yaw)});
}

// Periodic value noise. The same variation that darkens the stone also pits its normal.
function grain(size) {
    const layers = [4,8,16,32,64,128,256].map(n => {
        const v = Float32Array.from({length:n*n}, () => rand()-.5);
        const get = (i,j) => v[(i%n) + n*(j%n)];
        return (u,w) => {
            const x = u*n, y = w*n, i = Math.floor(x), j = Math.floor(y);
            const a = x-i, b = y-j;
            return ((1-a)*get(i,j) + a*get(i+1,j))*(1-b) + ((1-a)*get(i,j+1) + a*get(i+1,j+1))*b;
        };
    });
    const pixels = new Float32Array(size*size);
    for (let i=0; i<pixels.length; i++) {
        const u = i%size/size, v = Math.floor(i/size)/size;
        const s = layers.reduce((sum, sample, k) => sum + sample(u,v)*(1 - k*.08), 0);
        const vein = Math.sin(80*v + s*3 + 5*layers[0](u,v));
        pixels[i] = 0.72*s + rand()*.58 - (rand() < .018 ? 1.3 : 0) + .12*vein;
    }
    return (x,y) => pixels[((x+size)%size) + size*((y+size)%size)];
}
function texture(name, size, pixel, sRGB) {
    const image = new PNG({width:size, height:size});
    for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
        const result = pixel(x,y);
        for (let k=0; k<4; k++) image.data[(x+y*size)*4+k] = Math.max(0, Math.min(255, Math.round(result[k] ?? 255)));
    }
    return asset(`textures/${name}.png`, 'texture', PNG.sync.write(image), {
        sRGB, maxSize:1024, filterMode:'linear', wrapMode:'repeat', premultiplyAlpha:false,
    });
}
const stone = grain(512);
const patina = texture('limestone', 512, (x,y) => {
    const v = 219 + stone(x,y)*32;
    return [v,v,v];
}, true);
const normal = texture('limestone-normal', 512, (x,y) => [
    128 + 16*(stone(x-1,y)-stone(x+1,y)), 128 + 16*(stone(x,y-1)-stone(x,y+1)), 254,
], false);
const mote = texture('mote', 48, (x,y) => [255,255,255,255*Math.max(0,1-Math.hypot(x-23.5,y-23.5)/24)**1.8], true);
const limestone = asset('materials/limestone.esmaterial', 'material', json({
    version:'1.0', type:'material', shader:'builtin:model', blendMode:9,
    depthTest:true, depthWrite:true, cull:0, properties:{u_normalMap:normal,u_metallic:0,u_roughness:.88},
}));

// One saved mesh per distinct part. The returned function instances it in the scene.
export function part(file, mesh, {glow = 0, stone = false, shadows = true} = {}) {
    if (!(mesh instanceof Mesh) || !mesh.count) throw new Error(`Empty mesh ${file}`);
    const ref = asset(`meshes/${file}.esmesh`, 'mesh', mesh.encode());
    const data = {
        mesh:ref, enabled:true, lit:!glow, opaque:true, castShadows:!glow && shadows,
        color:rgba(glow ? [glow,glow,glow] : [1,1,1]),
        ...(stone ? {texture:patina, material:limestone} : {}),
    };
    return (name, parent, p = [0,0,0], yaw = 0, scale = [1,1,1]) =>
        node(name, parent, {position:cm(p),rotation:rotation(yaw),scale:vec(scale)}, {type:'MeshRenderer', data});
}

export function lamp(name, parent, position, color, intensity, radius, flicker = true) {
    node(name, parent, {position:cm(position)}, {type:'Light',data:{
        type:0, color:rgba(color), intensity, radius:radius*100, innerRadius:12, falloff:1.8, enabled:true,
    }}, ...flicker ? [{type:'Firelight', data:{intensity, phase:rand()*27}}] : []);
}
export function particles(name, parent, p, fire = false) {
    node(name,parent,{position:cm(p)}, {type:'ParticleEmitter', data:{
        enabled:true, looping:true, playOnStart:true, simulationSpace:0, texture:mote,
        shape:2, shapeSize:vec(fire ? [26,5,26] : [1650,880,1550]), rate:fire ? 82 : 62,
        maxParticles:fire ? 65 : 440, lifetimeMin:fire ? .22 : 4, lifetimeMax:fire ? .52 : 7,
        speedMin:0,speedMax:0, gravity:vec(fire ? [27,390,0] : [5,-5,1]),
        startColor:rgba(fire ? [1,.54,.08,.96] : [1,.78,.46,.65]),
        endColor:rgba(fire ? [1,.16,.01,0] : [1,.83,.6,0]),
        startSizeMin:fire ? 31 : 2, startSizeMax:fire ? 56 : 6,
        endSizeMin:fire ? 7 : 1, endSizeMax:fire ? 13 : 3, blendMode:1,
    }});
}

export function lighting() {
    const cameras = group('Views');
    const views = [
        ['Gallery', [-6.65,5.7,25.4], [-1.5,.18,0], 60.5],
        ['Choir', [0,1.62,15.6], [0,4.6,0], 52],
        ['Transept', [7.45,2.75,11.45], [-1.25,4.68,1], 64],
        ['Vespers', [-2.45,1.85,6.7], [.15,2.71,.7], 47],
    ];
    for (const [i,[name, eye, target, fov]] of views.entries()) {
        node(name, cameras, {position:cm(eye), rotation:aim(sub(target,eye))},
            {type:'Camera',data:{projectionType:0, fov, nearPlane:8, farPlane:14500, isActive:true, priority:i===0?10:0, clearFlags:3}},
            {type:'AbbeyView', data:{key:i+1}});
    }
    node('Camera brain', cameras, {}, {type:'CameraBrain', data:{defaultBlend:1.05,blendCurve:3}});
    const daylight = group('Daybreak');
    node('Morning sun', daylight, {position:cm([0,10,10]),rotation:aim([-1,-.84,.35])}, {type:'Light',data:{
        type:1, enabled:true, color:rgba([1,.82,.66]), intensity:1.26,
        meshShadows:true, shadowExtent:2500, shadowStrength:.977, shadowSoftness:.94,
    }});
    node('Open sky',daylight,{}, {type:'Light',data:{type:2,enabled:true,color:rgba([.85,.82,.91]),intensity:.268,
        hemisphere:true,groundColor:rgba([.68,.44,.31])}});
    const effect = (type, uniforms, colors = {}) => ({type,enabled:true,uniforms,colors});
    node('Air and lens',daylight,{}, {type:'PostProcessVolume', data:{isGlobal:true, weight:1,priority:0,effects:[
        effect('ssao',{u_radius:75,u_intensity:1.32,u_bias:.05,u_power:1.6}),
        effect('heightFog',{u_density:.000095,u_baseHeight:0,u_heightFalloff:.00025,u_startDistance:490,
            u_maxOpacity:.62,u_inscatter:.66,u_skyFog:.1,u_volumetric:.88,u_volumeRange:4000,u_sunExponent:3},
            {u_fogColor:rgba([.47,.398,.348])}),
        effect('bloom',{u_threshold:1.03,u_intensity:.62,u_radius:1.36}),
        effect('colorGrade',{u_exposure:-.06,u_contrast:1.057,u_saturation:.88}),
        effect('vignette',{u_intensity:.27,u_softness:.76}),
        effect('fxaa',{u_intensity:1}),
    ]}});
    particles('Gilded dust',daylight,[0,4.5,9.75]);
}
export function save() {
    asset('scenes/main.esscene','scene',json({version:4,name:'Rose Abbey',entities}));
    console.log(`Rose Abbey · ${entities.length} entities`);
}
