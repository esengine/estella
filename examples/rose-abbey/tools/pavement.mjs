// SPDX-License-Identifier: Apache-2.0
import { Mesh, rgb, tint, vary, rand, TAU, sin, cos } from './masonry.mjs';
import { group, part } from './scene.mjs';
import { sides, gold } from './sanctuary.mjs';

const slate = rgb(0x655c59), pearl = rgb(0xb9af97), ochre = rgb(0xc89659);
const center = 12.55;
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
    border(5.59,.034,ochre);
    border(5.35,.2,slate);
    border(5.28,.056,pearl);
    border(4.98,.28,rgb(0x524a4b));
    border(4.89,.064,pearl);
    border(3.32,.096,pearl);
    border(3.19,.052,slate);
    border(2,.034,ochre);
    for (let j=0;j<24;j++) {
        const t = j*TAU/24;
        const long = j%3===0;
        const tip = long ? 4.845 : 4.27;
        for (const s of sides) {
            m.inlay([at(long ? 1.96 : 2.79,t),at(3.48,t+.082*s),at(tip,t)],.016,s<0?pearl:slate);
            m.inlay([at(3.78,t+.13),at(4.23,t+.13+s*.038),at(4.55,t+.13)],.016,s<0?ochre:slate);
        }
        for (let i=0;i<3;i++) {
            const u = t+TAU*i/72;
            m.inlay([at(5.01,u),at(5.12,u+.009),at(5.22,u),at(5.12,u-.009)],.018,ochre);
        }
    }
    part('wind-rose',m,{stone:true,shadows:false})('Wind rose',parent,[0,0,center]);
}

function runner(parent) {
    const m = new Mesh();
    const red = rgb(0x971c28), trim = rgb(0xe8b064);
    function strip(x,z,w,l,c,y=.033) {
        m.inlay([[x-w/2,z],[x+w/2,z],[x+w/2,z+l],[x-w/2,z+l]],y,c);
    }
    // Ragged warp ends and missing lengths show the paving between pieces.
    for (const [first,last] of [[4.16,7.34],[9.82,14.24],[14.64,16.31],[18.14,25.28]]) {
        const n = 30, width = 2.62/n;
        for (let i=0; i<n; i++) {
            const x = (i+.5-n/2)*width;
            const start = first - rand()*.16 - (i>n*.69 ? .079 : 0) - (rand()<.16 ? .28 : 0);
            const end = last + rand()*.13 + (i<6 ? .18 : 0) + (rand()<.22 ? .17 : 0);
            strip(x,start,width,end-start,vary(red,.052),.026);
            if (rand()<.51) strip(x,end,.011+rand()*.032,rand()*.149,red,.027);
        }
        for (const s of sides) {
            strip(s*1.157,first-.019,.037,last-first+.064,trim);
            strip(s*1.044,first-.014,.016,last-first+.029,trim);
            for (let z=first+.18; z<last-.04; z+=.34) {
                const x = s*.94;
                m.inlay([[x,z-.063],[x+.04,z],[x,z+.063],[x-.04,z]],.032,trim);
            }
        }
        for (let z=first+.83; z<last-.21; z+=1.95) {
            for (const s of sides) for (const d of sides) {
                const a = (x,r) => [s*x,z+r*d];
                m.inlay([a(0,.46),a(.422,0),a(.328,0),a(0,.388)],.033,trim);
                m.inlay([a(0,.316),a(.12,.096),a(0,0)],.033,s===d ? trim : ochre);
                m.inlay([a(0,0),a(.12,.096),a(.255,0)],.033,s===d ? ochre : trim);
            }
        }
    }
    for (let i=0;i<22;i++) {
        const x = (rand()-.5)*2.6, z = rand()<.55 ? 7.73 : 17.82;
        strip(x,z+rand()*.25,.044+rand()*.22,.033+rand()*.106,rand()<.1?gold:red);
    }
    part('runner',m,{shadows:false})('Broken runner',parent);
}

export function pavement() {
    const parent = group('Nave floor');
    const m = new Mesh();
    m.box(0,-.152,12,30,.262,30,rgb(0x443c3b));
    for (let row=0; row<32; row++) {
        const z = row*.925-2.43;
        for (let i=-15; i<15; i++) {
            const x = i+.5*(row%2);
            const color = vary(Math.hypot(x,z-center)<5.48 ? rgb(0x817a77) : rgb(0xa2907f),.165);
            const cut = .012+rand()*.034, a = x-.495,b = x+.495,d = z-.457,f = z+.457;
            const outline = [[a+cut,d],[b,d],[b,f-cut],[b-cut,f],[a,f],[a,d+cut]];
            m.inlay(outline,0,color);
            // A light worn lip at two edges and a dark joint along the others.
            m.inlay([[a+cut,d],[b,d],[b-.013,d+.016],[a+cut,d+.016]],.002,tint(color,1.36));
            m.inlay([[a,f],[b-cut,f],[b-cut,f-.011],[a,f-.011]],.002,tint(color,.69));
        }
    }
    part('paving',m,{stone:true})('Limestone flags',parent);
    dial(parent);
    runner(parent);
}
