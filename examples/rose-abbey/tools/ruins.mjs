// SPDX-License-Identifier: Apache-2.0
import { Mesh, cos, sin, TAU, rand, vary, tint, rgb } from './masonry.mjs';
import { falloff, group, part } from './scene.mjs';
import { ash, stone, pale, sides, gold } from './sanctuary.mjs';

const oak = rgb(0x80452b), dark = rgb(0x51291e), edge = rgb(0x865035);
export function benches() {
    const m = new Mesh(), parent = group('Choir stalls');
    m.box(0,.417,0,3.07,.105,.52,oak);
    m.box(0,.355,.178,3.02,.113,.11,dark);
    m.box(0,.739,.232,2.986,.459,.086,oak);
    m.box(0,.979,.234,3.106,.038,.103,edge);
    m.box(0,.896,.279,2.965,.015,.013,gold);
    m.box(0,.54,.28,2.99,.058,.024,dark);
    for (let j=-2;j<=2;j++) {
        m.box(j*.483,.741,.295,.079,.414,.044,dark);
        m.box(j*.483,.914,.313,.082,.034,.023,edge);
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
    const shade = falloff('pew-shadow',[.011,.007,.004],.59,true);
    // The roof collapse left three rows in place and threw the next bench sideways.
    const rows = [
        [-6.973,5.345,.227,.725],[-6.814,9.226,.197,.69,.727],
        [-5.82,12.818,Math.PI-.421,.773,.844],[-6.51,14.26,-.15,.936],
        [-6.14,16.02,-.018,1.026],[-6.22,17.37,-.064,1.027],
        [6.35,5.68,-.465,.562],[6.41,8.14,.135,.841],[6.56,9.81,.278,.889],
        [6.29,14.69,.035,1.035],[6.31,16.42,-.02,1.064],[6.29,18.07,.059,1],
    ];
    for (const s of sides) for (let j=0; j<4; j++) rows.push([s*6.23,19.72+1.61*j,s*.017,1]);
    for (const [i,[x,z,yaw,width,height=.862]] of rows.entries()) {
        const row = group(`Oak pew ${i+1}`,parent,[x,0,z],yaw);
        pew('Carved oak',row,[0,0,0],0,[width,height,.922]);
        shade('Contact shadow',row,[0,.005,0],0,[2.615*width,1,1.05]);
    }
}

function fallen(parent) {
    const m = new Mesh();
    // Displaced blocks from the arch, some still attached by their mortar.
    for (const [x,z,l,w,h,a] of [
        [-7.945,10.39,1.73,1.208,.925,.432],[-12.19,10.26,1.94,1.31,.96,.21],
        [-8.29,6.486,2.33,1.058,.912,.281],[-9.75,8.43,1.21,1.283,.615,-.18],
        [-6.61,8.17,1.24,.83,.49,-.08],[-10.27,9.56,1.08,.85,.61,.665],
    ]) {
        const start = m.count, n = l>1.5?3:2;
        for (let k=0;k<n;k++) {
            m.box((k+.5-n/2)*l/n,0,0,l/n-.01,h,w,vary(stone,.19));
        }
        m.move(start,x+9.35,h*.5,z-9.62,a);
    }
    for (let j=0;j<26;j++) {
        const start = m.count, x = rand()*3.89 - .18, z = rand()*3.95-2.84;
        m.box(0,0,0,.37+rand()*.43,.19+rand()*.35,.34+rand()*.25,vary(ash));
        m.move(start,x,.083+rand()*.139,z,rand()*3,rand());
    }
    for (let j=0;j<14;j++) {
        const start = m.count;
        m.box(0,0,0,rand()*1.58+.68,.08+rand()*.12,.13,vary(dark));
        m.move(start,rand()*3.2,rand()*.22+.083,rand()*3.7-1.51,rand()*4,rand()-.4);
    }
    part('fallen-masonry',m,{stone:true})('Fallen vault',parent,[-9.35,0,9.62]);
}
function fragments(parent) {
    // One shared scattering of broken faces. Most chips stay close to the fracture.
    const m = new Mesh();
    for (let j=0;j<72;j++) {
        const t = rand()*TAU, u = Math.sqrt(rand()), r = .025+Math.pow(rand(),2.37)*.292*(1.3-u);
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
    for (const [i,[x,z,k]] of [[-8.84,10.31,1.54],[-9.12,12.36,.834],[-9.85,13.63,1.052],[-7.38,10.83,.67],[-8.07,6.42,.91],[-7.19,8.41,1.08],[-9.71,13.56,.92],[-10.74,13.985,.819],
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
        curtain.box(s*19.82,2,-10.28,4.28,13.38,3.18,ash);
        curtain.box(s*19.82,8.52,-10.28,4.61,.42,3.49,stone);
        for (let k=0;k<3;k++) {
            curtain.box(s*(18.06+k*1.74),9.03,-8.9,.74,.72,.66,stone);
        }
        curtain.box(s*13.5,-2.6,-14.35,8.65,9.41,2.58,ash);
        curtain.box(s*13.5,2.11,-14.35,8.74,.34,2.79,stone);
        curtain.arch(s*13,1.68,-14.35,4.1,3.52,.63,1.4,stone,12,[.57,.28],.013);
    }
    // The gable of the north return is visible above the chapel roof.
    curtain.box(-10.68,5.93,-5.44,3.69,11.84,1.15,ash);
    for (const x of [-11.18,-9.25]) {
        curtain.box(x,11.93,-5.35,1.09,2.57,.94,stone);
        curtain.box(x,12.888,-5.35,1.19,.182,1.08,pale);
        curtain.beam(x-.51,13.12,x+.55,13.76,.24,-5.35,.876,stone);
    }
    part('cloister',curtain,{stone:true})('Beyond the arcade',parent);
}

export function dawn() {
    const sky = new Mesh(), horizon = new Mesh();
    // A distant horizon beyond the broken walls. The sky is a gradient dome, with no background picture.
    const bands = [
        [-.36,[.344,.304,.274]],[0,[.711,.623,.54]],[.11,[.553,.48,.43]],
        [.28,[.276,.266,.296]],[.59,[.154,.205,.3]],[1.562,[.096,.134,.224]],
    ];
    const pos = (i,a) => [81*sin(TAU*i/64)*cos(a),81*sin(a),-81*cos(TAU*i/64)*cos(a)];
    for (let i=0;i<64;i++) {
        for (let j=1;j<bands.length;j++) {
            const [a,c] = bands[j-1], [b,d] = bands[j];
            const color = (i,v) => v.map((k,index)=>k*(1+(.63-index*.134)*sin(TAU*i/64)));
            sky.face([pos(i,a),pos(i+1,a),pos(i+1,b),pos(i,b)],
                [color(i,c),color(i+1,c),color(i+1,d),color(i,d)]);
        }
    }
    for (let j=0;j<3;j++) {
        const hills = Array.from({length:160},(_,i) => {
            const t = TAU*i/160, r = 67-j*12;
            return [sin(t)*r,2-j*1.76+sin(8*t+j)*.86 + sin(3*t)*1.42+rand()*.916,-cos(t)*r];
        });
        for (let i=0;i<160;i++) {
            const [x,y,z] = hills[i], [u,v,w] = hills[(i+1)%160];
            horizon.face([[x,-18,z],[u,-18,w],[u,v,w],[x,y,z]],tint([.31,.28,.28],1-.28*j));
        }
    }
    part('dawn',sky,{glow:1.135})('Dawn',null,[0,4,10]);
    part('ridge',horizon,{glow:1})('Distant hills',null,[0,0,10]);
}
