// SPDX-License-Identifier: Apache-2.0
import { Mesh, rand, sin, cos, rgb, tint, vary } from './masonry.mjs';
import { falloff, group, lamp, part, particles } from './scene.mjs';
import { ash, stone, pale, iron, gold, velvet, sides, courses, niche } from './sanctuary.mjs';

const pitch = 6.1, start = 1, wall = 14.46;
const springScale = 6/6.44;
const shadow = rgb(0x72615b), walnut = rgb(0x593629);
const quarter = Math.PI/2;

function shaft(broken) {
    const m = new Mesh();
    m.lathe(0,0,[[0,1.09],[.13,1.09],[.24,.96],[.29,.96]],8,ash);
    m.lathe(0,0,[[.29,.82],[.42,.82],[.51,.68],[.61,.68]],8,stone);
    const height = broken ? 2.03 : 5.83;
    m.lathe(0,0,[[.6,.56],[height,.56]],8,stone);
    for (let j=0;j<4;j++) {
        const base = m.count;
        m.box(0,(height+.58)/2,.546,.31,height-.58,.195,ash);
        m.box(0,(height+.58)/2,.651,.215,height-.58,.044,stone);
        m.move(base,0,0,0,j*quarter);
    }
    if (!broken) {
        m.lathe(0,0,[[5.74,.68],[5.86,.68],[5.89,.74],[5.98,.74],[6.12,.91],[6.26,.91]],8,pale);
        m.box(0,6.31,0,1.71,.155,1.71,ash);
        m.box(0,6.429,0,1.78,.082,1.78,stone);
    } else {
        m.lathe(0,0,[[2.015,.51],[2.17,.46]],8,ash);
    }
    return part(broken?'stump':'pier',m,{stone:true});
}

function arch(broken) {
    const arc = new Mesh();
    const cut = broken ? [.46,0] : [1,1];
    arc.arch(0,6.44,0,4.8,3.94,.65,1.16,ash,13,cut,.009);
    for (const s of sides) {
        arc.arch(0,6.44,s*.569,4.92,3.995,.155,.19,stone,13,cut,.009);
        arc.arch(0,6.44,s*.554,5.83,4.54,.116,.23,shadow,13,cut);
    }
    if (!broken) {
        // The surviving high-level gallery carries the ends of the old rafters.
        // Each bay contributes half a pier at each end.
        for (const s of sides) {
            arc.box(s*(pitch/2-.25),9.43,0,.5,5.95,1.13,ash);
            arc.box(s*(pitch/2-.27),11.92,0,.54,.218,1.34,stone);
            arc.box(s*(pitch/2-.24),12.54,0,.48,.75,1.15,shadow);
            arc.box(s*(pitch/2-.28),12.97,0,.56,.177,1.31,stone);
            arc.box(s*(pitch/2-.126),10.91,.68,.252,2.61,.3,stone);
            arc.slab([[s*.09,11.22],[s*2.68,11.22],[s*2.68,7.37]],0,.8,shadow);
        }
        arc.box(0,11.16,0,pitch-.88,.64,.99,shadow);
        arc.box(0,11.43,0,pitch,.14,1.12,stone);
        arc.box(0,12.31,0,pitch-.88,.67,.8,ash);
        for (let j=0;j<4;j++) arc.box((j-1.5)*1.19,11.72,0,.15,.62,.58,stone);
    }
    return part(broken?'shattered-arch':'nave-arch',arc,{stone:true});
}

function banner() {
    const m = new Mesh();
    // Alternating pleats change the surface normal across the cloth. Gold braid follows each fold.
    const z = i => .15 + .094*cos(i*Math.PI/3);
    const x = i => (i-9)*.116;
    m.box(0,.04,.106,2.49,.134,.122,walnut);
    for (const s of sides) m.box(s*1.25,.04,.106,.096,.15,.157,gold);
    for (let k=0;k<18;k++) {
        const tear = [1,5,12,15].includes(k) ? .87 : rand()*.36;
        const bottom = -2.27 - .42*(1-Math.abs(k-8.5)/9) + tear;
        const fold = (a,b,y,h,d,c) => {
            const at = (t,y) => [x(k+t),y,z(k)*(1-t)+z(k+1)*t+d];
            m.face([at(a,y),at(b,y),at(b,h),at(a,h)],c);
        };
        fold(0,1,bottom,0,0,tint(vary(velvet,.104),1.85));
        if (k===1 || k===16) fold(.1,.55,bottom+.018,0,.008,gold);
        if (k===8 || k===9) fold(k===8?.46:0,k===9?.54:1,-1.66,-.427,.013,tint(rgb(0xf6c374),1.33));
        if (k>=6 && k<12) fold(0,1,-.943,-.851,.016,tint(rgb(0xf6c374),1.33));
        if (k===3 || k===14) fold(.23,.36,bottom+.028,0,.009,stone);
    }
    return part('gonfalon',m);
}
function sconces() {
    const s = new Mesh(), flame = new Mesh();
    s.box(0,-.39,-.29,.115,.135,.76,iron);
    s.beam(-.06,-.67,.01,-.07,.16,0,.15,iron);
    s.lathe(0,0,[[-.34,.115],[-.259,.149],[-.103,.333],[-.034,.33]],10,iron);
    s.lathe(0,0,[[-.08,.346],[-.046,.354],[-.004,.354]],10,gold);
    flame.lathe(0,0,[[-.016,.349],[.017,.344],[.063,.239],[.079,.106]],10,[1,.215,.029]);
    for (let j=0;j<4;j++) {
        const h = j===0 ? .543 : .193+rand()*.09;
        const begin = flame.count;
        flame.lathe(0,0,[[0,.072],[.124,.086],[h*.64,.047],[h,.002]],5,[1,.69,.3]);
        flame.move(begin,j===0?0:.148*sin(j*2.1),.03,j===0?0:.14*cos(j*2.1),0,j?.28:-.095);
    }
    // The flame stands in the bowl: its shadow would be the whole floor under it.
    const bowl = part('sconce',s,{shadows:false}), heat = part('fire',flame,{glow:9.64});
    const haze = falloff('brazier-haze',[1,.401,.156],.185);
    return (parent,i,bay) => {
        const fire = group('Brazier '+i,parent,[1.026,2.2,0],quarter);
        const size = [.86,.91,.86];
        bowl('Forged bowl',fire,[0,0,0],0,size);
        heat('Live coals',fire,[0,0,0],0,size);
        haze('Fire glow',fire,[.01,.19,.14],-quarter,[1.36,1.52,1]);
        particles('Embers '+i,fire,[0,.027,0],true);
        const radius = bay===0 ? 4.31 : bay===3 ? 5.46 : 5.94;
        const power = bay===0 ? 9.36 : bay===3 ? 8.04 : 9.86;
        lamp('Brazier light '+i,fire,[0,.27,.115],[1,.554,.257],power,radius);
    };
}

function sideWall() {
    const m = new Mesh();
    courses(m,0,0,0,pitch,6.04,ash,6,14);
    for (const y of [.24,5.98]) m.box(0,y,.048,pitch,.23,.33,stone);
    m.box(0,6.193,.044,pitch,.186,.51,ash);
    for (const s of sides) {
        m.box(s*(pitch/2-.79),8.314,-.27,1.58,4.24,.49,ash);
        m.box(s*(pitch/2-.16),5.115,.16,.316,10.23,.73,stone);
        m.box(s*(pitch/2-.16),5.91,.15,.38,.28,1.02,pale);
        m.box(s*1.31,7.32,-.174,.66,2.22,.368,ash);
    }
    niche(m,0,6.23,-.01,1.923,1.895,stone,false);
    m.arch(0,8.125,-.142,2.31,1.899,.738,.568,ash,9,[1,1],.009);
    m.box(0,10.658,-.376,3.37,.783,.27,ash);
    m.box(0,11.23,-.235,pitch,.71,.74,shadow);
    return part('aisle-wall',m,{stone:true});
}

export function arcade() {
    const parent = group('Arcades');
    const column = shaft(false), stump = shaft(true), vault = arch(false), ruin = arch(true);
    const flag = banner(), torch = sconces(), bay = sideWall();
    const roof = new Mesh();
    const glint = falloff('sun-haze',[1,.838,.675],.182);
    let lamps = 0;
    for (const s of sides) {
        const row = s===1 ? 9.56 : 10.05;
        const aisle = group(s===1?'South aisle':'North aisle',parent);
        for (let j=0;j<5;j++) {
            const z = start+j*pitch, fallen = s===-1 && j===1;
            const pivot = group(`Pier ${s} · ${j+1}`,aisle,[s*row,0,z],s===1 ? Math.PI : 0);
            if (fallen) stump('Fractured shaft',pivot);
            else {
                column('Clustered shaft',pivot,[0,0,0],0,[.924,springScale,.924]);
                if (j===0 || j===2 || j===3) {
                    torch(pivot,++lamps,j);
                    if (j!==3) flag('Processional banner',pivot,[0,5.936,-s*.756],s===1 ? Math.PI : 0,[.896,1,1]);
                    if (j===0 && s===-1) glint('Sun through the breach',pivot,[.28,5.81,1.14],0,[3.02,3.06,1]);
                }
            }
            if (j<4) {
                const p = [s*row,0,z+pitch/2];
                if (s===-1 && j<2) ruin('Broken rib',aisle,p,j===0?-quarter:quarter,[1,springScale,1]);
                else vault('Ogive',aisle,p,quarter,[1,springScale,1]);
            }
            bay('Clerestory '+(j+1),aisle,[s*wall,0,z-1.236],-s*quarter,[1,.964,1]);
            if (fallen) continue;
            const rib = roof.count;
            roof.arch(0,6.005,0,wall-row-1,3.36,.56,.89,ash,12,[1,1],.009);
            roof.arch(0,6.005,.37,wall-row-.81,3.43,.115,.23,stone,12);
            roof.move(rib,s*(wall+row)/2,0,z);
            // A masonry return and an oak plate carry the rafters on the ruined side.
            if (s === -1 && j === 0) {
                roof.box(-row,8.946,z,.96,5.89,1.26,ash);
                roof.box(-row,11.81,z,1.15,.29,1.47,stone);
                roof.box(-row,12.36,z,.91,.86,.94,ash);
                roof.lathe(-row,z,[[12.69,.71],[12.87,.76],[14.91,.04]],8,shadow);
                roof.beam(-wall,7.03,-row,9.18,.41,z-.52,.36,walnut);
                roof.beam(-row,9.6,-row,12.23,.18,z+.66,.16,stone);
            }
            roof.box(s*row,11.77,z,.45,.31,pitch,walnut);
            // Open sky over the nave. Splintered rafters and traces of the high vault remain.
            for (let k=0;k<4;k++) {
                const h = 1.27 + rand()*3;
                roof.beam(s*row,11.866,s*(row-h),11.866+h*.83,.253,z-2+k*1.31,.276,walnut);
            }
            if (j<3) {
                const offset = roof.count;
                roof.arch(0,10.68,z,18.3,10.08,.868,.78,shadow,20,s===1?[0,.27]:[.22,0],.018);
                roof.arch(0,10.68,z+.358,18.55,10.19,.183,.22,stone,20,s===1?[0,.27]:[.22,0]);
                if (j===0) roof.move(offset,s*.13,-1.23,0);
            }
            roof.box(s*12.07,10.7,z,4.818,.31,.31,walnut);
            if (s===1) roof.beam(13.87,9.36,row,6.17,.306,z-(j===1?2.026:.265),.32,walnut);
            if (s===-1 && j===2) roof.beam(-14.32,6.41,-row,8.85,.545,z-.05,.53,walnut);
            else if (s===1 || j>0) roof.beam(s*13.95,6.26,s*10.14,10.66,.264,z-.14,.267,walnut);
        }
        for (const x of [10.47,13.88]) roof.box(x*s,10.63,13.9,.358,.526,27.5,walnut);
    }
    part('rafters',roof,{stone:true})('Vault fragments',parent);
}
