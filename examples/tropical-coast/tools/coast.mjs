// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Mesh, noise, smooth, mix, clamp, hash, texture, normalMap, asset } from './assets.mjs';

// One longitudinal section per landmark, metres. Z, west foot, spine X, east foot,
// spine height, fraction of the eastern slope that exposes bare cliff.
const stations = [
  [-168, -75, -58, -43, -4, .65], [-135, -79, -48, -23, 33, .66],
  [-108, -86, -37, -10, 67, .82], [-85, -86, -36, -9, 64, .87],
  [-69, -83, -41, -7, 59, .86], [-58, -81, -43, -12, 55, .84],
  [-50, -77, -53, -37, 43, .75], [-42, -74, -56, -44, 41, .76],
  [-31, -71, -53, -36, 60, .69], [-18, -68, -47, -29, 66, .66],
  [-9, -68, -45, -18, 60, .46], [-4, -70, -48, -12, 56, .31],
  [1, -73, -50, -8, 48, .16], [4, -73, -52, -14, 44, .23],
  [6, -72, -54, -33, 42, .51], [11, -69, -55, -42, 39, .69],
  [21, -69, -57, -47, 35, .81], [31, -75, -58, -46, 32, .74],
  [47, -87, -58, -40, 24, .62], [65, -103, -50, -28, 29, .41],
  [83, -115, -43, -18, 38, .35],
  [111, -126, -31, 6, 45, .41], [140, -148, -33, 19, 48, .5],
  [170, -145, -42, 27, 44, .5],
];

// Hermite slopes in world metres with a horizontal tangent at each extremum.
function section(z) {
  let i = 0;
  while (i + 2 < stations.length && z > stations[i + 1][0]) i++;
  const a = stations[i], b = stations[i + 1];
  const span = b[0] - a[0], t = clamp((z - a[0]) / span);
  const slope = (j, k) => {
    if (j <= 0 || j >= stations.length - 1) return 0;
    const [l, m, r] = [stations[j - 1], stations[j], stations[j + 1]];
    const p = (m[k] - l[k]) / (m[0] - l[0]), q = (r[k] - m[k]) / (r[0] - m[0]);
    return p * q <= 0 ? 0 : 2 * p * q / (p + q);
  };
  const at = k => mix(a[k], b[k], t * t * (3 - 2 * t)) +
    t * (1 - t) * span * ((1 - t) * slope(i, k) - t * slope(i + 1, k));
  const crag = 1.7 * noise(z / 6, 1) + .7 * noise(z / 2, 3) + .26 * noise(z * 1.8, 2);
  return { west: at(1) + crag, spine: at(2) + noise(z / 8, 5) * 2, east: at(3) + crag,
    height: at(4) + noise(z / 4, 6) * 1.6, wall: at(5) };
}

// Outlying stacks, including the low, partly submerged reef off the point.
// Their tidal footprints belong to the water bake as well as the visible mesh.
const stacks = [[-137, -34, 27, 20, 32], [-2.8, -.7, 2.1, 1.4, .58],
  [-1, -3.7, 1.3, 2.6, .45], [-5, -5.5, 1.35, 1.1, .77], [1., -.6, 1.1, .83, .33]];
const waterline = z => -22.5 + .0068 * (z - 12) ** 2 + 1.6 * noise(z / 9, 6)
  + .35 * noise(z / 2.8, 7) + 1.8 * Math.sin(z * .167);
// Project the submarine ledge from the nearest point of either cliff.
// Distances taken along x alone leave the shoulders dry wherever the
// coast turns back on itself. Store only segments within reach of a row.
function terrace(z) {
  const edges = [];
  let p = section(z - 23);
  for (let j = -22; j <= 23; j++) {
    const q = section(z + j);
    for (const side of ['east', 'west']) {
      const x0 = p[side], dx = q[side] - x0;
      edges.push({ x0, dx, dz: 1 - j, inv: 1 / (1 + dx * dx) });
    }
    p = q;
  }
  return x => {
    let nearest = 23 ** 2;
    for (const edge of edges) {
      const dx = x - edge.x0;
      if (Math.abs(dx) > 23 + Math.abs(edge.dx)) continue;
      const t = clamp((dx * edge.dx + edge.dz) * edge.inv);
      nearest = Math.min(nearest, (dx - t * edge.dx) ** 2 + (edge.dz - t) ** 2);
    }
    const d = Math.sqrt(nearest);
    if (d >= 23) return -40;
    const ridge = noise(x / 8, z / 11, 98);
    const channel = smooth(.06, .72, noise(x / 3, z / 8, 57) + .33 * noise(x / 2, z / 2, 32));
    const lip = 12.4 + 4 * ridge - 4.6 * channel;
    const h = -.38 - .063 * d + .22 * ridge - .57 * channel + .14 * noise(x / 3, z / 3, 52);
    return mix(Math.max(-40, h - Math.max(0, d - lip) ** 1.65 * .62), -40, smooth(18, 23, d));
  };
}

function bed(x, z, s, ledge = terrace(z)) {
  // The same toe as the rendered wall. Only its foot is in the height map, so the visual
  // overhang has room to reach over the tide without filling the undercut with terrain.
  const toe = Math.max(s.west - x, x - s.east);
  let reef = Math.min(.28, -(toe + 1.65) * 1.12);
  for (const [cx, cz, a, b, h] of stacks) {
    if (Math.abs(cx - x) > a + 10 || Math.abs(cz - z) > b + 10) continue;
    const distance = (Math.hypot((x - cx) / a, (z - cz) / b) - .94) * Math.min(a, b);
    reef = Math.max(reef, Math.min(h * .54, 2.1, -distance * .82));
  }
  const run = waterline(z) - x + .65 * noise(x / 4, z / 4);
  // Curl the head of the beach into the undercut. A hard intersection between the
  // two slopes leaves a visible corner in the waterline and in the breaker fronts.
  const head = (z - 2 + .055 * x + noise(x / 7, z / 6, 42)) * 1.7;
  const curve = Math.min(run, head) - Math.max(0, 12 - Math.abs(run - head)) ** 2 / 48;
  const bay = Math.min(curve, (x - s.spine) * 1.6, 2 * (100 - z));
  const relief = 1 + noise(x / 17, z / 24, 11) * .4 + noise(x / 8, z / 10, 3) * .21;
  // A shallow outer bar breaks a second line of waves, with deeper cuts
  // across it where receding water can escape the pocket beach.
  const channel = smooth(-.5, .7, noise(z / 12, x / 25, 8));
  const bar = smooth(0, 6, -bay) * (.15 * noise(x / 4, z / 7, 5) + .1 * noise(x / 6, z / 2, 17)
    + (.72 - .55 * channel) * Math.exp(-(((bay + 17 + 2.3 * noise(z / 7, x / 6, 28)) / 4.5) ** 2)));
  const sand = Math.min(2.9, bay * (.049 + smooth(17, 56, -bay) * .36 * relief) + bar);
  const bottom = Math.max(reef, sand, ledge(x)) + .035 * noise(x, z) + .024 * noise(x / 3, z / 4, 18);
  return mix(Math.max(-39, bottom), -40, smooth(150, 190, Math.max(Math.abs(x), Math.abs(z))));
}

export function seabed() {
  const size = 400, n = 1025;
  const rows = Array.from({ length: n }, (_, j) => {
    const z = (j / (n - 1) - .5) * size;
    return { coast: section(z), ledge: terrace(z) };
  });
  const heightmap = texture('shelf', n, (_, __, i, j) => {
    const h = bed((i / (n - 1) - .5) * size, (j / (n - 1) - .5) * size, rows[j].coast, rows[j].ledge);
    const code = Math.round(clamp((h + 40) / 44) * 65535);
    return [code >> 8, code & 255, 0];
  }, 'field');
  const grains = new Float32Array(1024 ** 2);
  const albedo = texture('coral-sand', 1024, (u, v, x, y) => {
    const drift = noise(u * 7, v * 4, 23, 7, 4);
    const light = .822 + .073 * drift + .061 * noise(u * 29, v * 13, 45, 29, 13)
      + .014 * Math.cos((v * 21 + drift * .7) * Math.PI * 2) + .16 * hash(x, y);
    const shell = hash(x, y, 3) > .996 ? .42 : 1;
    const ripple = Math.sin((u * 36 + v * 11 + drift * .43) * Math.PI * 2);
    grains[y * 1024 + x] = .003 * hash(x, y) + .004 * (1 - shell) + .0011 * ripple;
    return [149, 124, 88].map(c => c * (light - .076 + ripple * .014) * shell);
  });
  const normal = normalMap('sand-ripples', 1024, grains, 7.8);
  const layer = asset('terrain/coral-sand.esterrainlayer', 'terrain-layer', JSON.stringify({
    albedo, normal, tint: [1, 1, 1], tile: 780, roughness: .83, normalStrength: .72, heightBlend: 0,
  }, null, 2) + '\n');
  return { heightmap, layers: [layer], heightmapFormat: 1, sizeX: size * 100, sizeZ: size * 100,
    cellSize: 45, detail: 1.6, height: 4400, collision: false };
}

export function limestone() {
  const relief = new Float32Array(1024 ** 2);
  const colour = texture('limestone', 1024, (u, v, x, y) => {
    const n = (w, h, seed) => noise(w * u, h * v, seed, w, h);
    const grit = n(370, 370, 2) + hash(x, y, 17) - .5;
    const chip = n(87, 96, 12) + .72 * n(150, 173, 5) + .54 * grit;
    const p = v + .012 * n(4, 4, 9) + .004 * n(12, 8, 1) + .0013 * chip;
    const beds = (w, h, seed) => noise(u * w, p * h, seed, w, h);
    const vein = beds(6, 72, 7) + .25 * chip;
    const pits = smooth(.85, 1.48, chip + .51 * n(36, 32, 4));
    const t = .8 + .084 * beds(5, 21, 2) + .055 * vein + .078 * beds(26, 203, 5)
      + .135 * n(23, 14, 2) + .157 * chip + .14 * grit - .43 * pits
      - .135 * (1 - smooth(0, .14, Math.abs(vein)));
    const fissure = smooth(.06, .006, Math.abs(beds(18, 3, 56) + .12 * vein)) * smooth(.2, .58, n(6, 9, 2));
    relief[y * 1024 + x] = .011 * chip + .015 * vein - .03 * pits - .054 * fissure + .006 * grit;
    return [224, 199, 163].map(c => c * (t - .24 * fissure));
  });
  const normal = normalMap('limestone-strata', 1024, relief, 13);
  const detail = texture('karst', 512, (u, v, i, j) => {
    const p = noise(56 * u, 49 * v, 7, 56, 49) + noise(102 * u, 120 * v, 6, 102, 120) * .65;
    const pores = .48 + .21 * p + .24 * (hash(i, j) - .5) + .097 * noise(12 * u, 77 * v, 5, 12, 77);
    return [255 * pores, 0, 0];
  }, 'data');
  return { colour, normal, detail };
}

// Loft from the sea floor up each face to a common crest. The lip of the notch
// extends over its foot. Small amplitude beds run across a much larger folded wall.
export function cape(records) {
  const m = new Mesh();
  const across = 78, long = 640, stride = 2 * across + 1;
  let eastArc = 0, westArc = 0, previous;
  // A metre of Z spans as much as twelve metres across the point.
  // Densify those turns by arc length so the wall can carry real ribs.
  const cuts = [-163];
  let last = section(-163);
  for (let j = 1; j <= long; j++) {
    const z = mix(-163, 166, j / long), s = section(z);
    const n = Math.ceil(Math.abs(s.east - last.east) / .84) || 1;
    for (let l = n - 1; l >= 0; l--) cuts.push(z - l / n * (329 / long));
    last = s;
  }
  for (let j = 0; j < cuts.length; j++) {
    const z = cuts[j], s = section(z);
    if (previous) {
      eastArc += Math.hypot(z - cuts[j - 1], s.east - previous.east);
      westArc += Math.hypot(z - cuts[j - 1], s.west - previous.west);
    }
    previous = s;
    for (let i = -across; i <= across; i++) {
      const dir = i < 0 ? -1 : 1;
      const foot = i < 0 ? s.west : s.east;
      const t = 1 - Math.abs(i / across);
      const top = Math.max(1, s.height);
      const y0 = mix(-4, top, t);
      const w = y0 / top;
      const wall = i < 0 ? .64 : s.wall;
      const slope = clamp((w - wall) / (1 - wall));
      const inset = .13 * Math.max(w, 0) + .87 * slope ** 1.42;
      const wear = smooth(.4, 5.8, y0) * (1 - smooth(.63, .95, w));
      const bed = y0 + 1.5 * noise(z / 15, y0 / 19, 21);
      const ribs = .88 * noise(z / 3.7, y0 / 13, 34) + .53 * noise(z / 1.5, y0 / 4, 6);
      const ledges = .66 * noise(z / 13, bed / 2.4, 22) + .18 * noise(z / 3, bed / .9, 13);
      const tooth = .7 * noise(z / 5, y0 / 3, 12) + .19 * noise(z * 1.5, y0, 17);
      const seams = Math.sin(2.2 * bed + .24 * noise(z, y0 / 3, 29));
      const joint = smooth(.48, .95, noise(z / 3, y0 / 14, 96));
      const lip = wear * (2.55 + 1.62 * ribs + 1.19 * ledges - 2.5 * joint + .16 * seams)
        + (1 - inset) * (tooth + .36 * noise(z, y0, 81));
      const x = mix(foot, s.spine, inset) + dir * lip;
      // Across the nose the front faces along Z. Let the same ledges stand
      // proud of that face, instead of stretching over its entire breadth.
      const face = i > 0 ? smooth(1, 5, z) * (1 - smooth(6, 12, z)) : 0;
      const flutes = noise(x / 2.7, bed / 11, 8) + .46 * noise(x / 1.15, bed / 6, 61);
      const ledge = noise(x / 6, bed / 1.6, 33) + .45 * seams;
      const cut = smooth(.25, .88, noise(x / 3, bed / 16, 44));
      const depth = z + face * wear * (1.08 + 1.11 * flutes + .57 * ledge - 1.52 * cut);
      const y = y0 + .56 * noise(z / 2, x / 2) + .18 * noise(z * 2, x);
      const pocket = .19 * noise(x, y / 3) + .27 * noise(z / 4, y / 9)
        + face * (.23 * cut + .135 * noise(x / 2, y / 5, 6));
      const green = smooth(wall - .17, wall + .17, w + pocket) * smooth(2, 8, y);
      const shadow = (.065 + .935 * smooth(.5, 6.8, y)) * (1 - .53 * joint) * (1 - face * .62 * cut);
      // Rain streaks carry organic matter below the vegetation line.
      const drainage = smooth(.2, .78, .68 * noise(x / 1.3, depth / 2.9, 35) + .53 * noise(ledges, depth / 4, 21));
      const mineral = shadow * (1 - .47 * drainage * smooth(.06, .68, w))
        * (.87 + .37 * ribs + .19 * ledges + .14 * tooth + .19 * noise(z / 14, y / 16, 31)
        + .21 * noise(z / 1.2, y / 8, 67) + .17 * noise(z * 3, y * 2, 55)
        + face * (.29 * flutes + .21 * ledge));
      const colour = [.95, .985, 1].map((c, k) =>
        mix(c * mineral, [.33, .4, .145][k] * (.88 + .65 * noise(z / 4, y / 4)), green));
      const arc = i < 0 ? westArc : eastArc;
      const index = m.add(x, y, depth, (arc + .31 * ribs) / 13, (y + .25 * ledges + .035 * x) / 12, colour);
      if (i > -across && j > 0) {
        m.face(index - stride - 1, index - 1, index);
        m.face(index - stride - 1, index, index - stride);
      }
      if (y > 3 && z > -137 && z < 118 && hash(i, j, 73) < .64 * green + .001) {
        const hue = noise(x / 5, z / 5, 32) + .46 * noise(z, y);
        const kind = hue > .29 ? 1 : hue < -.3 ? 0 : 2;
        const r = (.29 + hash(i, j, 3) ** 1.7 * .81) * (1.12 + .52 * noise(z / 4, x / 4))
          * (.77 + .23 * green);
        records.push(kind, Math.round(x * 100), Math.round((y - r * .21) * 100), Math.round(depth * 100),
          Math.round(hash(i, j, 7) * 628) / 100, Math.round(r * 100) / 100);
      }
    }
  }
  return m.save('headland');
}

export function seaStacks() {
  const m = new Mesh(), sides = 104;
  for (const [x, z, a, b, h] of stacks) {
    const rings = h > 5 ? 68 : 12;
    for (let j = 0; j <= rings; j++) {
      const t = j / rings, y = mix(-2.4, h, t);
      for (let i = 0; i <= sides; i++) {
        const u = i / sides, theta = u * Math.PI * 2;
        const seam = noise(u * 18, t * 6, 1, 18, 0);
        const ledge = noise(u * 6, t * 24, 2, 6, 0);
        const span = (1 - smooth(.7, 1, t) ** 1.7) * (.99 + .084 * seam + .033 * ledge
          + .083 * smooth(.3, 4, y) - .12 * t);
        const shade = (.24 + .16 * seam + .13 * ledge) * (.46 + .54 * smooth(0, h * .19, y));
        const k = m.add(x + a * Math.cos(theta) * span, y + .056 * h * seam * span,
          z + b * Math.sin(theta) * span, u * Math.ceil(a * .5), y / 12, [shade, shade, shade]);
        if (i && j) {
          m.face(k - sides - 2, k - 1, k);
          m.face(k - sides - 2, k, k - sides - 1);
        }
      }
    }
  }
  return m.save('sea-stacks');
}

// Fallen blocks and smaller chips form fans under the cliff and shoals around the point.
// Embed the bottom ring in the same height field the surf reads.
export function scree() {
  const m = new Mesh();
  const fans = [
    [-39, 11, 1.6], [-31, 8, .75], [-15, 5.6, 1.15], [-7, 5, .59],
    [-2, -1, .75], [-17, -16, 2.3], [-37, -36, 2.5], [-8, -84, 3.1],
    [-47, 23, 1.5], [-45, 31, 1.3], [-38, 45, .78], [-30, 52, .48],
    [-26, 57, .87], [-20, 64, .41], [-13, 73, .72],
  ];
  fans.forEach(([cx, cz, size], fan) => {
    for (let j = 0; j < 21; j++) {
      const random = k => hash(fan, j, k);
      const radius = size * (j === 0 ? 1 : .04 + .55 * random(1) ** 3);
      const x = cx + (random(2) - .5) * size * 6, z = cz + (random(3) - .5) * size * 3;
      const y = Math.min(bed(x, z, section(z)), bed(x - .36, z - .36, section(z - .36)),
        bed(x + .36, z + .36, section(z + .36)));
      const tint = .34 + random(4) * .43, tilt = random(8) - .5;
      const sides = 9, height = radius * (.48 + .8 * random(5));
      const start = m.vertices.length;
      for (const [ring, [r, h]] of [[.87, -1], [1, .3], [.68, .82], [.19, 1]].entries()) {
        for (let k = 0; k < sides; k++) {
          const a = (k / sides + random(6)) * 2 * Math.PI;
          const extent = r * radius * (.73 + .51 * random(15 + k));
          const dx = Math.cos(a) * extent, dz = Math.sin(a) * extent * (.63 + random(7) * .6);
          const dy = (h + .27 * random(40 + k + ring * 10)) * height + tilt * dz;
          const value = tint * (.55 + .18 * ring + .18 * random(30 + k));
          const seat = ring ? y + dy : Math.min(y + dy, bed(x + dx, z + dz, section(z + dz)) - .32);
          m.add(x + dx, seat, z + dz, (x + dx + dy) / 6, (z + dz - dy) / 6, [value, value, value]);
        }
        if (!ring) continue;
        for (let k = 0; k < sides; k++) {
          const a = start + (ring - 1) * sides, b = a + sides, next = (k + 1) % sides;
          m.face(a + k, b + k, b + next);
          m.face(a + k, b + next, a + next);
        }
      }
      const top = start + sides * 3;
      for (let k = 1; k < sides - 1; k++) m.face(top, top + k + 1, top + k);
    }
  });
  return m.save('fallen-blocks');
}
