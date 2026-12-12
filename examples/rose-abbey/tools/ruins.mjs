// SPDX-License-Identifier: Apache-2.0
import { Mesh, cos, sin, TAU, rand, vary, tint, rgb } from './masonry.mjs';
import { group, part } from './scene.mjs';
import { ash, stone, sides, gold } from './sanctuary.mjs';

const oak = rgb(0x80402a), dark = rgb(0x51251b), edge = rgb(0x9e5131);
export function benches() {
    const m = new Mesh(), parent = group('Choir stalls');
    m.box(0,.417,0,3.07,.105,.52,oak);
    m.box(0,.355,.178,3.02,.113,.11,dark);
    m.box(0,.739,.232,2.986,.459,.086,oak);
    m.box(0,.974,.234,3.106,.07,.115,edge);
    m.box(0,.896,.279,2.965,.018,.013,gold);
    m.box(0,.54,.28,2.99,.058,.024,dark);
    for (let j=-2;j<=2;j++) {
        m.box(j*.483,.741,.295,.054,.437,.044,dark);
        m.box(j*.483,.914,.313,.069,.048,.023,edge);
    }
    for (const s of sides) {
        const x = s*1.48;
        m.box(x,.329,0,.133,.262,.564,dark);
        m.box(x,.541,.237,.152,1.082,.152,dark);
        m.box(x,.295,-.195,.132,.59,.132,dark);
        m.box(x,.617,.009,.166,.073,.58,edge);
        m.box(x,1.053,.237,.18,.062,.18,edge);
        m.lathe(x,.237,[[1.081,.108],[1.263,.013]],4,oak);
    }
    const pew = part('pew',m);
    for (const s of sides) {
        let index = 0;
        for (const z of [5.48,7.16,8.84,10.52,12.2,13.88,15.56,17.24,18.92,20.6,22.28,23.96]) {
            index++;
            if (s===-1 && (index===2 || index===3 || index===4)) continue;
            if (s===1 && (index===4 || index===5)) continue;
            const x = z>8 && z<16 ? 5.85 : 5.48;
            const yaw = index===1 ? .16*s : (s===-1 && index===5 ? -.45 : rand()*.044-.022);
            pew(`Oak pew ${s} · ${index}`,parent,[x*s,0,z],yaw);
        }
    }
    pew('Dislodged pew',parent,[-5.78,0,9.98],.31);
}

function fallen(parent) {
    const m = new Mesh();
    // Collapsed drums and a dislodged capital lie across the missing bay.
    for (const [x,z,r,l,a] of [[-.2,-1,.64,2.24,.32],[1.3,.15,.58,2.33,-.41],
        [2.43,-1,.51,1.48,.52],[.89,1.22,.62,1.72,.96],[-2.03,.72,.75,1.38,-.64]]) {
        const start = m.count;
        const h = l/2;
        m.lathe(0,0,[[-h,r*.93],[-h+.08,r],[h-.08,r],[h,r*.93]],8,vary(stone));
        m.lathe(0,0,[[h-.22,r*1.016],[h-.124,r*1.016]],8,ash);
        m.move(start,x,r*.92,z,a,Math.PI/2);
    }
    for (let j=0;j<21;j++) {
        const start = m.count, x = rand()*3.57 - .14, z = rand()*3-1.4;
        m.box(0,0,0,.37+rand()*.43,.19+rand()*.35,.34+rand()*.25,vary(ash));
        m.move(start,x,.16+rand()*.45,z,rand()*3,rand());
    }
    for (let j=0;j<14;j++) {
        const start = m.count;
        m.box(0,0,0,rand()*1.58+.68,.08+rand()*.12,.13,vary(dark));
        m.move(start,rand()*3.2,rand()*.38+.25,rand()*3.7-1.51,rand()*4,rand()-.4);
    }
    part('fallen-masonry',m,{stone:true})('Fallen vault',parent,[-9.35,0,9.62]);
}
function fragments(parent) {
    // One shared scattering of broken faces. Most chips stay close to the fracture.
    const m = new Mesh();
    for (let j=0;j<72;j++) {
        const t = rand()*TAU, u = Math.sqrt(rand()), r = .025+Math.pow(rand(),3)*.235*(1.3-u);
        const col = vary(ash,.42);
        const x = 3.55*u*cos(t), z = 2.66*u*sin(t);
        const ring = Array.from({length:5},(_,i)=>{
            const a = TAU*i/5 + t;
            return [x + cos(a)*r*(.84+rand()*.4),-.013,z+sin(a)*r*.76];
        });
        const top = ring.map(([u,_,v]) => [x+(u-x)*.64,r*(.31+rand()*.69),z+(v-z)*.58]);
        for (let i=0;i<5;i++) {
            const k = (i+1)%5;
            m.face([ring[i],top[i],top[k],ring[k]],col);
        }
        m.face(top.reverse(),tint(col,1.09));
    }
    const rubble = part('shards',m,{stone:true});
    for (const [i,[x,z,k]] of [[-8.84,10.31,1.54],[-7.19,8.41,1.08],[-9.71,13.56,.92],[-10.03,15.36,.8],
        [-5.64,4.1,.76],[5.29,4.06,.61],[8.97,9.43,.57],[11.83,11.62,1.18],[-6.67,15.12,.44],
        [-3,7.42,.49],[3.21,16.67,.54],[-8.86,18.26,.57]].entries()) {
        rubble(`Scree ${i+1}`,parent,[x,0,z],rand()*TAU,[k,k,k]);
    }
}

export function ruins() {
    const parent = group('Collapse');
    fallen(parent);
    fragments(parent);
    const curtain = new Mesh();
    // Cap the two open ends of the aisles with remnants of the outer cloister.
    for (const s of sides) {
        curtain.box(s*12.11,.22,-.75,5.24,.44,.82,ash);
        for (let j=0;j<9;j++) {
            const x = s*(9.82+j*.59);
            const height = j === 0 || j === 8 ? 1.19 : .535;
            curtain.lathe(x,-.73,[[.43,.177],[.55,.152],[.64,.114],[height+.43,.14]],6,stone);
        }
        curtain.box(s*12.18,1.059,-.73,5.29,.19,.43,stone);
        curtain.box(s*17.1,2,-10.28,4.28,13.38,3.18,ash);
        curtain.box(s*17.1,8.52,-10.28,4.61,.42,3.49,stone);
        for (let k=0;k<3;k++) {
            curtain.box(s*(15.31+k*1.74),9.03,-8.9,.74,.72,.66,stone);
        }
        curtain.box(s*13.5,-2.6,-14.35,8.65,9.41,2.58,ash);
        curtain.box(s*13.5,2.11,-14.35,8.74,.34,2.79,stone);
        curtain.arch(s*13,1.68,-14.35,4.1,3.52,.63,1.4,stone,12,[.57,.28],.013);
    }
    part('cloister',curtain,{stone:true})('Beyond the arcade',parent);
}

export function dawn() {
    const sky = new Mesh(), horizon = new Mesh();
    // A distant horizon beyond the broken walls. The sky is a gradient dome, with no background picture.
    const bands = [
        [-.36,[.46,.32,.28]],[0,[.89,.698,.498]],[.11,[.72,.594,.54]],
        [.28,[.385,.395,.49]],[.59,[.154,.205,.3]],[1.562,[.096,.134,.224]],
    ];
    const pos = (i,a) => [81*sin(TAU*i/64)*cos(a),81*sin(a),-81*cos(TAU*i/64)*cos(a)];
    for (let i=0;i<64;i++) {
        for (let j=1;j<bands.length;j++) {
            const [a,c] = bands[j-1], [b,d] = bands[j];
            const color = (i,v) => v.map((k,index)=>k*(1+(.52-index*.08)*sin(TAU*i/64)));
            sky.face([pos(i,a),pos(i+1,a),pos(i+1,b),pos(i,b)],
                [color(i,c),color(i+1,c),color(i+1,d),color(i,d)]);
        }
    }
    for (let j=0;j<3;j++) {
        const hills = Array.from({length:160},(_,i) => {
            const t = TAU*i/160, r = 67-j*12;
            return [sin(t)*r,4-j*1.76+sin(8*t+j)*1.11 + sin(3*t)*2+rand()*1.36,-cos(t)*r];
        });
        for (let i=0;i<160;i++) {
            const [x,y,z] = hills[i], [u,v,w] = hills[(i+1)%160];
            horizon.face([[x,-18,z],[u,-18,w],[u,v,w],[x,y,z]],tint([.31,.28,.28],1-.28*j));
        }
    }
    part('dawn',sky,{glow:1.58})('Dawn',null,[0,4,10]);
    part('ridge',horizon,{glow:1})('Distant hills',null,[0,0,10]);
}
