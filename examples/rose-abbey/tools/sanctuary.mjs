// SPDX-License-Identifier: Apache-2.0
import { Mesh, TAU, cos, sin, rgb, tint, vary, rand } from './masonry.mjs';
import { falloff, group, lamp, part } from './scene.mjs';

export const ash = rgb(0x92867f), pale = rgb(0xd7c6aa), stone = rgb(0xb6a79a);
export const iron = rgb(0x423538), gold = rgb(0xe9ab54), velvet = rgb(0xa31729);
export const sides = [-1,1];

export function courses(m, x,y,z,w,h, c, columns, rows) {
    m.box(x, y+h/2, z-.27, w,h,.48,tint(c,.34));
    const bw = w/columns, bh = h/rows;
    for (let j=0; j<rows; j++) for (let i=0; i<columns + j%2; i++) {
        const left = Math.max(-w/2, (i - j%2*.5)*bw - w/2);
        const right = Math.min(w/2, (i + 1 - j%2*.5)*bw - w/2);
        const color = tint(vary(c,.16), j === 0 ? .68 : 1);
        m.band(x+(left+right)/2,y+(j+.5)*bh,right-left-.011,bh-.012,z+rand()*.009,color);
    }
}

// A sunburst of twelve lobes. Each medallion has a cast lead surround and faceted panes.
function rose(sanctuary) {
    const parent = group('Rose window',sanctuary);
    const ribs = new Mesh(), glass = new Mesh();
    const navy = rgb(0x514f52), blue = rgb(0x8ba5bd), garnet = rgb(0xff615c);
    const amber = rgb(0xffd386), ivory = rgb(0xffedd4), rim = rgb(0xcabda9);
    const point = (r,t) => [r*cos(t), r*sin(t)];
    const disc = (m,x,y,z,r,c,n=20) => m.slab(Array.from({length:n}, (_,j) => {
        const a = j*TAU/n;
        return [x+r*cos(a),y+r*sin(a)];
    }),z,0,c);

    disc(glass,0,0,.02,3.18,navy,72);
    for (let j=0; j<12; j++) {
        const t = (j+.5)*TAU/12, d = TAU/24;
        const [x,y] = point(1.98,t), [u,v] = point(2.8,t-d);
        // Two upper panes have lost their glass. The dark reveals interrupt the ring.
        const missing = j===4 || j===5;
        // The long lancets under the roundels are built from four tapered strips.
        for (let k=0; k<4; k++) {
            const a = t + d*(k/2-1), b = a+d*.5;
            glass.slab([point(.72,a+.009),point(2.56,a+.009),point(2.56,b-.009),point(.72,b-.009)],.037,0,
                missing ? rgb(0x373437) : vary(k===0 || k===3 ? rgb(0x6993c3) : blue,.113));
        }
        for (const s of sides) {
            const a = t + s*.022, b = t + s*(d-.066);
            glass.slab([point(2.64,a),point(3.05,a),point(3.05,b),point(2.64,b)],.04,0,
                missing ? rgb(0x312c29) : j%2 ? rgb(0xdab680) : rgb(0xc7ac81));
        }
        ribs.beam(...point(.77,t-d),...point(2.56,t-d),.094,.131,.135,rim);
        ribs.beam(...point(2.6,t),...point(3.04,t),.039,.124,.07,rim);
        ribs.ring(x,y,.17,.386,.127,.105,rim,24);
        ribs.ring(x,y,.196,.363,.026,0,ash,24);
        ribs.ring(u,v,.161,.138,.052,.09,pale,12);
        disc(glass,u,v,.139,.15,missing ? navy : amber,12);
        const color = missing ? rgb(0x454241) : j%2 ? amber : garnet;
        disc(glass,x,y,.12,.39,color,24);
        ribs.beam(0,0,...point(.73,t),.025,.16,0,ash);
    }
    for (const [r,w,z,d,c] of [
        [.69,.034,.145,.035,gold],[.725,.085,.18,.12,rim],[2.51,.10,.15,.14,rim],
        [2.98,.076,.12,.12,pale],[3.055,.11,.16,.21,ash],[3.16,.08,.215,.26,pale],
        [3.24,.22,.11,.22,stone],[3.46,.056,.14,.25,rim],
    ]) ribs.ring(0,0,z,r,w,d,c,60,0,TAU,r>3.2?.013:0);
    disc(glass,0,0,.123,.716,ivory,36);
    ribs.ring(0,0,.18,.062,.018,.04,pale,12);
    const at = [0,7.836,.115], size = [.953,.953,1];
    part('rose-tracery',ribs)('Carved tracery',parent,at,0,size);
    part('rose-glass',glass,{glow:1.876})('Rose glass',parent,at,0,size);
    const mist = falloff('rose-haze',[1,.953,.938],.339);
    mist('Light in the dust',parent,[2.58,7.68,1.13],0,[6.47,5.14,1]);
    lamp('Light through the rose',parent,[2.312,7.674,2.08],[1,.964,.978],6.59,7.08,false);
    lamp('Reflected sky',parent,[-1.07,10.447,2.13],[.879,.916,1],3.014,6.416,false);
}

// Narrow paired lancets with a quatrefoil above them.
export function niche(m,x,y,z,w,h,c, inset=true) {
    const half = w/2;
    if (inset) {
        m.slab([[x-half,y],[x+half,y],[x+half,y+h],[x,y+h+w*.81],[x-half,y+h]],z,0,tint(iron,.45));
    }
    m.arch(x,y+h,z+.06,w,w*.82,w*.102,.19,c,8);
    for (const s of sides) {
        m.box(x+s*(half+w*.05),y+h/2,z+.06,w*.1,h,.19,c);
        m.arch(x+s*w*.24,y+h*.9,z+.045,w*.425,w*.355,w*.054,.128,c,5);
    }
    m.box(x,y+h*.45,z+.05,w*.057,h*.9,.12,c);
    m.ring(x,y+h+w*.316,z+.06,w*.128,w*.052,.155,c,16);
    for (const s of sides) {
        m.beam(x+s*.113*w,y+h+w*.203,x+s*.24*w,y+h*.9+w*.35,w*.046,z+.052,.115,c);
    }
    m.box(x,y,z+.06,w*1.31,.13,.32,c);
}

function apse(parent) {
    const a = new Mesh();
    courses(a,0,0,0,10.25,11.82,stone,11,25);
    a.slab([[-5.12,11.81],[5.12,11.81],[0,16.14]],-.25,.51,ash);
    a.box(0,11.8,.075,10.38,.17,.305,stone);
    for (const s of sides) {
        a.beam(0,16.15,s*5.34,11.75,.36,-.03,.94,ash);
        a.beam(0,15.82,s*5.26,11.5,.105,.24,.36,pale);
        const x = s*4.58;
        a.lathe(x,0,[[0,.73],[.36,.73],[.52,.55],[12.15,.55],[12.44,.846],[12.79,.846],[12.91,.922],[13.09,.87],[15.39,.035]],8,ash);
        a.lathe(x,0,[[12.12,.69],[12.24,.8],[12.34,.8]],8,stone);
        a.box(x,6.42,.57,.29,11.34,.29,stone);
        a.box(x,6.42,.725,.175,11.34,.06,pale);
        const pilaster = s*3.74;
        a.lathe(pilaster,.25,[[0,.51],[.31,.51],[.44,.37],[.68,.37],[.75,.31],[5.58,.31],[5.61,.36],[5.76,.38],[5.97,.5],[6.11,.5]],8,stone);
        a.lathe(pilaster,.52,[[.6,.105],[5.68,.105]],8,pale);
        for (const offset of [1.8,2.69]) niche(a,s*offset,1,.025,.724,2.14,pale);
        a.box(s*2.49,.84,.13,1.99,.22,.54,stone);
    }
    a.arch(0,5.98,.135,7.16,7.58,.609,.59,pale,18,[1,1],.015);
    a.arch(0,5.98,.36,7.2,7.58,.13,.29,stone,22);
    a.arch(0,5.98,.12,8.12,8.1,.092,.49,pale,22);
    part('apse',a,{stone:true})('High gable',parent);
    const chapel = new Mesh();
    courses(chapel,0,0,0,5.9,9.85,tint(ash,.749),6,22);
    for (const s of sides) {
        chapel.box(2.43*s,5.04,.09,.49,10.08,.65,stone);
        chapel.box(2.43*s,5.04,.43,.21,10.05,.2,pale);
        chapel.box(2.43*s,9.52,.2,.8,.28,.94,ash);
        chapel.box(2.43*s,10.37,.04,.6,1.25,.61,stone);
        chapel.box(2.43*s,11.06,.04,.74,.21,.74,ash);
    }
    chapel.box(0,3.04,.08,5.92,.22,.31,stone);
    chapel.box(0,9.12,.08,5.92,.31,.56,stone);
    for (let i=0;i<6;i++) chapel.box(i-.5*5,10.14,-.19,.69,.66,.49,ash);
    niche(chapel,0,3.12,.023,2.17,3.77,ash);
    // Buttresses and low offsets shade the side chapels at the break in the roof.
    for (const s of sides) {
        const x = 1.925*s;
        chapel.box(x,4.47,.128,.354,8.94,.83,ash);
        chapel.box(x,.39,.137,.52,.78,1.026,stone);
        chapel.box(x,8.74,.134,.416,.217,.89,stone);
        chapel.box(x,9.12,.219,.591,.22,.991,stone);
    }
    const chapelPiece = part('chapel',chapel,{stone:true});
    chapelPiece('South chapel',parent,[7.17,0,-2.105],.77);
    chapelPiece('North chapel',parent,[-8.18,0,-1.895],-.54,[1.307,1,1]);
}

function altar(parent) {
    const steps = new Mesh(), cloth = new Mesh(), table = new Mesh(), inlay = new Mesh();
    for (let j=0; j<4; j++) {
        const w = 8.6-j*.45, d = 4.09-j*.245;
        steps.box(0,.085+.17*j,d/2,w,.158,d,vary(stone));
        steps.box(0,.148+.17*j,d/2,w+.06,.044,d+.049,pale);
    }
    for (const s of sides) {
        const x = 2.33*s;
        steps.lathe(x,1.21,[[.68,.5],[.82,.5],[.91,.35],[1.39,.33],[1.61,.61],[1.79,.61]],8,pale);
        table.box(x,1.8,1.21,1.04,.063,.86,gold);
    }
    table.box(0,1.205,1.55,3.35,1.04,1.01,pale);
    table.box(0,1.30,2.072,3.12,.69,.043,stone);
    table.box(0,1.19,2.1,3,.46,.016,pale);
    table.box(0,.764,1.55,3.61,.16,1.2,stone);
    table.box(0,1.748,1.55,3.72,.16,1.25,pale);
    table.box(0,1.647,1.55,3.62,.05,1.16,gold);
    cloth.box(0,1.84,1.56,1.41,.023,1.34,velvet);
    cloth.box(0,1.293,2.224,1.41,1.11,.026,velvet);
    for (const s of sides) {
        cloth.band(.627*s,1.293,.032,1.11,2.241,gold);
        cloth.band(.581*s,1.293,.01,1.11,2.241,gold);
    }
    for (let i=-17; i<=17; i++) cloth.band(i*.04,.724,.024,.084,2.245,gold);
    cloth.band(0,.841,1.41,.035,2.242,gold);
    cloth.ring(0,1.36,2.248,.19,.015,0,gold,28);
    cloth.band(0,1.315,.056,.69,2.252,gold);
    cloth.band(0,1.386,.44,.049,2.254,gold);

    table.lathe(0,1.35,[[1.84,.44],[1.91,.44],[2.07,.24],[2.24,.18],[2.29,.23]],8,gold);
    table.box(0,3.4,1.35,.22,2.34,.17,gold);
    table.box(0,3.8,1.35,1.86,.214,.18,gold);
    table.ring(0,3.8,1.34,.59,.065,.112,gold,48);
    inlay.band(0,3.4,.083,2.32,1.443,[1,.84,.49]);
    inlay.band(0,3.8,1.84,.077,1.444,[1,.84,.49]);
    inlay.ring(0,3.8,1.404,.608,.022,0,[1,.78,.3],48);
    for (const s of sides) {
        for (const [x,y,w,h] of [[.88*s,3.8,.096,.31],[0,3.4+s*1.11,.31,.096]]) table.box(x,y,1.35,w,h,.22,gold);
    }
    part('steps',steps,{stone:true})('Four steps',parent);
    part('altar',table)('Altar and cross',parent);
    part('gold-leaf',inlay,{glow:2.78})('Gold leaf',parent);
    part('frontal',cloth)('Crimson frontal',parent);
    const wax = new Mesh(), glow = new Mesh();
    for (let i=0; i<11; i++) {
        const x = (i%4-1.5)*.148 + rand()*.028, z = (Math.floor(i/4)-1)*.149;
        const h = .1 + rand()*.265, r = .033 + rand()*.029;
        wax.lathe(x,z,[[0,r],[h,r],[h+.012,r*.7]],7,rgb(0xffe5b6));
        wax.box(x,h+.026,z,.009,.044,.009,iron);
        glow.lathe(x,z,[[h+.026,.012],[h+.046,.029],[h+.071,.023],[h+.144,.002]],5,[1,.65,.18]);
    }
    const candles = part('candles',wax), flames = part('wicks',glow,{glow:7.5});
    for (const s of sides) {
        for (const [i,[x,y,z]] of [[1.21,1.83,1.56],[2.34,1.84,1.23],[3.25,.68,2.11],[3.26,.68,2.73],[3.8,.17,3.86]].entries()) {
            const set = group(`Votives ${s} · ${i+1}`,parent,[x*s,y,z],rand()*.7);
            candles('Wax',set);
            flames('Wicks',set);
        }
        lamp(s===1?'Votive light':'Gospel light',parent,[2.44*s,2.38,1.98],[1,.66,.365],4.86,3.94);
        lamp('Step light '+s,parent,[3.36*s,1.52,3.18],[1,.655,.33],3.15,4.18);
    }
    lamp('Gilt halo',parent,[0,3.82,2.23],[1,.801,.588],2.49,5.05,false);
    lamp('Candle bounce',parent,[0,2.11,4.639],[1,.749,.516],5.32,6.685,false);
}

export function sanctuary() {
    const parent = group('Sanctuary');
    apse(parent);
    rose(parent);
    altar(parent);
}
