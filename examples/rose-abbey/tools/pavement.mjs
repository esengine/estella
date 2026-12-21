// SPDX-License-Identifier: Apache-2.0
import { Mesh, rgb, tint, vary, rand, TAU, sin, cos } from './masonry.mjs';
import { group, part } from './scene.mjs';
import { sides } from './sanctuary.mjs';

const slate = rgb(0x746e70), pearl = rgb(0xb2ada7), ochre = rgb(0xc6b59d);
const center = 12.65;
function dial(parent) {
    const m = new Mesh();
    // A two-tone wind rose with a broken border, laid into the same courses as the aisle.
    const at = (r,t) => [cos(t)*r,sin(t)*r];
    function border(r,w,c,cuts=96,joint=.008) {
        for (let j=0;j<cuts;j++) {
            const a = TAU*(j+joint)/cuts, b = TAU*(j+1-joint)/cuts;
            m.inlay([at(r,a),at(r+w,a),at(r+w,b),at(r,b)],.013,vary(c));
        }
    }
    border(5.36,.052,ochre);
    border(5.05,.266,slate);
    border(4.97,.077,pearl);
    border(3.53,.072,pearl);
    border(3.43,.044,slate);
    for (let j=0;j<16;j++) {
        const t = (j+.5)*TAU/16;
        const inner = j%2 ? 2.17 : 1.78;
        for (const s of sides) {
            m.inlay([at(inner,t),at(3.39,t+.077*s),at(4.946,t)],.016,s<0?pearl:rgb(0x98928e));
        }
    }
    for (const s of sides) for (const [x,w,y,c] of [
        [1.79,.055,.018,pearl],[1.93,.09,.019,slate],[2.04,.033,.02,pearl],
    ]) {
        const a = s*x, b = s*(x+w);
        for (let i=0; i<4; i++) {
            const from = -8.54+5.425*i, to = from+5.425;
            m.inlay([[a,from],[b,from],[b,to],[a,to]],y,c);
        }
    }
    part('wind-rose',m,{stone:true,shadows:false})('Wind rose',parent,[0,0,center]);
}

function runner(parent) {
    const m = new Mesh();
    const red = rgb(0xa5262d), trim = rgb(0xf0bc68);
    function strip(x,z,w,l,c,y=.033) {
        m.inlay([[x-w/2,z],[x+w/2,z],[x+w/2,z+l],[x-w/2,z+l]],y,c);
    }
    // Ragged warp ends and missing lengths show the paving between pieces.
    for (const [first,last,shift] of [[4.32,7.68,.087],[10.36,14.06,.472],[14.61,16.24,.407],[18.321,25.28,.508]]) {
        const begin = m.count;
        const wool = first>18 ? tint(red,1.229) : red;
        const n = 16, width = 2.53/n;
        for (let i=0; i<n; i++) {
            const x = (i+.5-n/2)*width;
            const start = first - (i%7===3 || i%7===4 ? .21 : 0) - (rand()<.26 ? .11 : 0);
            const end = last + (i<5 ? .185 : 0) + (rand()<.24 ? .212 : 0);
            strip(x,start,width,end-start,vary(wool,.039),.026);
            if (rand()<.28) strip(x,end+.04,width,.122,wool,.027);
        }
        for (const s of sides) {
            strip(s*1.113,first-.019,.037,last-first+.064,trim);
            strip(s*1.011,first-.014,.016,last-first+.029,trim);
            for (let z=first+.18; z<last-.04; z+=.34) {
                const x = s*.94;
                m.inlay([[x,z-.063],[x+.04,z],[x,z+.063],[x-.04,z]],.032,trim);
            }
        }
        for (let z=first+(first>18 ? .575 : .815); z<last-.24; z+=1.83) {
            for (const s of sides) for (const d of sides) {
                const a = (x,r) => [s*x,z+r*d];
                m.inlay([a(0,.442),a(.348,0),a(.282,0),a(0,.374)],.033,trim);
                m.inlay([a(0,.067),a(.303,0),a(0,0)],.034,trim);
            }
        }
        m.move(begin,shift,0,0);
    }
    for (const [x,z,w,l] of [[-.12,7.93,.29,.13],[.42,8,.36,.09],[1.54,14.39,.32,.12],
        [.65,16.65,.43,.18],[1.66,16.52,.266,.125],[1.12,17.61,.29,.14]]) strip(x,z,w,l,red);
    part('runner',m,{shadows:false})('Broken runner',parent);
}

export function pavement() {
    const parent = group('Nave floor');
    // Two pieces, met in the joint after row 10: a baked surface follows six flames, and the altar's six stop short of where
    // the four down the nave begin.
    const choir = new Mesh(), nave = new Mesh();
    const joint = 10.5*.925-2.43;
    // The bed under the joints, in slabs no longer than the walls' own: what is worked out at a vertex needs one now and then.
    for (const [m,a,b,rows] of [[choir,-3,joint,2],[nave,joint,27,3]]) {
        for (let i=0; i<5; i++) for (let j=0; j<rows; j++) {
            const deep = (b-a)/rows;
            m.box(6*i-12,-.152,a+(j+.5)*deep,6,.262,deep,rgb(0x443c3b));
        }
    }
    for (let row=0; row<32; row++) {
        const m = row<11 ? choir : nave;
        const z = row*.925-2.43;
        for (let i=-15; i<15; i++) {
            const x = i+.5*(row%2);
            const tone = Math.hypot(x,z-center)<5.48 ? rgb(0x807e80) : rgb(0xa39687);
            // A sooty patch spreads out from the scorched stone at the near brazier.
            const soot = Math.exp(-(((x+9.1)/3.13)**2 + ((z-16.5)/4.94)**2));
            const color = tint(vary(tone,.123),1-.573*soot);
            const cut = .012+rand()*.034, a = x-.495,b = x+.495,d = z-.457,f = z+.457;
            const outline = [[a+cut,d],[b,d],[b,f-cut],[b-cut,f],[a,f],[a,d+cut]];
            m.inlay(outline,0,color);
            // A light worn lip at two edges and a dark joint along the others.
            m.inlay([[a+cut,d],[b,d],[b-.013,d+.016],[a+cut,d+.016]],.002,tint(color,1.36));
            m.inlay([[a,f],[b-cut,f],[b-cut,f-.011],[a,f-.011]],.002,tint(color,.69));
        }
    }
    part('paving-choir',choir,{stone:true})('Choir flags',parent);
    part('paving',nave,{stone:true})('Nave flags',parent);
    dial(parent);
    runner(parent);
}
