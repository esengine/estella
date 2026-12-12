// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Mesh, noise, smooth, mix, clamp, hash, texture, asset } from './assets.mjs';

// One longitudinal section per landmark, metres. Z, west foot, spine X, east foot,
// spine height, fraction of the eastern slope that exposes bare cliff.
const stations = [
  [-168, -75, -58, -43, -4, .65], [-135, -79, -48, -23, 33, .66],
  [-108, -86, -37, -10, 58, .71], [-83, -88, -38, -8, 53, .74],
  [-70, -82, -45, -15, 44, .68], [-53, -82, -59, -43, 31, .64],
  [-37, -79, -57, -37, 49, .72], [-19, -76, -49, -23, 63, .66],
  [-8, -78, -48, -10, 59, .39], [-2, -79, -49, -6, 56, .23],
  [3, -79, -50, -10, 52, .28], [6, -78, -52, -28, 48, .43],
  [12, -73, -57, -43, 45, .53], [22, -71, -61, -51, 40, .55],
  [34, -80, -63, -51, 34, .58], [47, -91, -63, -46, 27, .57],
  [65, -103, -54, -34, 32, .42], [83, -115, -45, -21, 38, .35],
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

const waterline = z => -23 + .0092 * (z - 14) ** 2 + 1.25 * noise(z / 9, 6);
function bed(x, z, s) {
  // The same toe as the rendered wall. Only its foot is in the height map, so the visual
  // overhang has room to reach over the tide without filling the undercut with terrain.
  const toe = Math.max(s.west - x, x - s.east);
  const reef = Math.min(3, -(toe + 1.25) * .91);
  const run = waterline(z) - x + .65 * noise(x / 4, z / 4);
  // Curl the head of the beach into the undercut. A hard intersection between the
  // two slopes leaves a visible corner in the waterline and in the breaker fronts.
  const head = (z - 2 + .055 * x + noise(x / 7, z / 6, 42)) * 1.7;
  const curve = Math.min(run, head) - Math.max(0, 12 - Math.abs(run - head)) ** 2 / 48;
  const bay = Math.min(curve, (x - s.spine) * 1.6, 2 * (100 - z));
  const relief = 1 + noise(x / 17, z / 24, 11) * .4 + noise(x / 8, z / 10, 3) * .21;
  const bar = smooth(0, 6, -bay) * (.19 * noise(x / 4, z / 7, 5) + .14 * noise(x / 6, z / 2, 17));
  const sand = Math.min(2.9, bay * (.086 + smooth(12, 47, -bay) * .46 * relief) + bar);
  const bottom = Math.max(reef, sand) + .04 * noise(x, z);
  return mix(Math.max(-39, bottom), -40, smooth(150, 190, Math.max(Math.abs(x), Math.abs(z))));
}

export function seabed() {
  const size = 400, n = 1025;
  const rows = Array.from({ length: n }, (_, j) => section((j / (n - 1) - .5) * size));
  const heightmap = texture('shelf', n, (_, __, i, j) => {
    const h = bed((i / (n - 1) - .5) * size, (j / (n - 1) - .5) * size, rows[j]);
    const code = Math.round(clamp((h + 40) / 44) * 65535);
    return [code >> 8, code & 255, 0];
  }, 'field');
  const albedo = texture('coral-sand', 512, (u, v, x, y) => {
    const drift = noise(u * 7, v * 4, 23, 7, 4);
    const light = .86 + .065 * drift + .046 * noise(u * 29, v * 13, 45, 29, 13)
      + .036 * Math.cos((v * 21 + drift * .7) * Math.PI * 2) + .16 * hash(x, y);
    const shell = hash(x, y, 3) > .996 ? .42 : 1;
    return [224, 188, 139].map(c => c * light * shell);
  });
  const layer = asset('terrain/coral-sand.esterrainlayer', 'terrain-layer', JSON.stringify({
    albedo, tint: [1, 1, 1], tile: 660, roughness: .84, normalStrength: .6, heightBlend: 0,
  }, null, 2) + '\n');
  return { heightmap, layers: [layer], heightmapFormat: 1, sizeX: size * 100, sizeZ: size * 100,
    cellSize: 45, detail: 1.6, height: 4400, collision: false };
}

export function limestone() {
  return texture('limestone', 1024, (u, v, x, y) => {
    const n = (w, h, seed) => noise(w * u, h * v, seed, w, h);
    const grit = n(370, 370, 2) + hash(x, y, 17) - .5;
    const chip = n(87, 96, 12) + .72 * n(150, 173, 5) + .54 * grit;
    const p = v + .012 * n(4, 4, 9) + .004 * n(12, 8, 1) + .0013 * chip;
    const beds = (w, h, seed) => noise(u * w, p * h, seed, w, h);
    const vein = beds(6, 72, 7) + .25 * chip;
    const pits = smooth(.85, 1.48, chip + .51 * n(36, 32, 4));
    const t = .8 + .084 * beds(5, 21, 2) + .055 * vein + .078 * beds(26, 203, 5)
      + .115 * n(23, 14, 2) + .119 * chip + .08 * grit - .43 * pits
      - .135 * (1 - smooth(0, .14, Math.abs(vein)));
    return [216, 192, 154].map(c => c * t);
  });
}

// Loft from the sea floor up each face to a common crest. The lip of the notch
// extends over its foot. Small amplitude beds run across a much larger folded wall.
export function cape(records) {
  const m = new Mesh();
  const across = 66, long = 540, stride = 2 * across + 1;
  let eastArc = 0, westArc = 0, previous;
  for (let j = 0; j <= long; j++) {
    const z = mix(-163, 166, j / long);
    const s = section(z);
    if (previous) {
      eastArc += Math.hypot(329 / long, s.east - previous.east);
      westArc += Math.hypot(329 / long, s.west - previous.west);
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
      const wear = smooth(-.8, 4.2, y0) * (1 - smooth(.63, .95, w));
      const bed = y0 + 1.5 * noise(z / 15, y0 / 19, 21);
      const ribs = .88 * noise(z / 3.7, y0 / 13, 34) + .53 * noise(z / 1.5, y0 / 4, 6);
      const ledges = .66 * noise(z / 13, bed / 2.4, 22) + .18 * noise(z / 3, bed / .9, 13);
      const tooth = .7 * noise(z / 5, y0 / 3, 12) + .19 * noise(z * 1.5, y0, 17);
      const x = mix(foot, s.spine, inset) + dir * (wear * (1.8 + ribs + ledges)
        + (1 - inset) * (tooth + .34 * noise(z, y0, 81)));
      const y = y0 + .56 * noise(z / 2, x / 2) + .18 * noise(z * 2, x);
      const green = smooth(wall - .18, wall + .16, w + .16 * noise(z / 4, y / 9) + .14 * noise(z, y / 3));
      const shadow = .17 + .83 * smooth(.6, 6, y);
      const mineral = shadow * (.72 + .19 * ribs + .14 * ledges + .14 * tooth + .19 * noise(z / 14, y / 16, 31)
        + .14 * noise(z / 1.2, y / 8, 67) + .09 * noise(z * 3, y * 2, 55));
      const colour = [1, .96, .9].map((c, k) =>
        mix(c * mineral, [.21, .365, .086][k] * (.8 + .46 * noise(z / 4, y / 4)), green));
      const arc = i < 0 ? westArc : eastArc;
      const index = m.add(x, y, z, (arc + .31 * ribs) / 13, (y + .25 * ledges) / 12, colour);
      if (i > -across && j > 0) {
        m.face(index - stride - 1, index - 1, index);
        m.face(index - stride - 1, index, index - stride);
      }
      if (y > 3 && z > -137 && z < 118 && hash(i, j, 73) < .69 * green + .014) {
        const hue = noise(x / 5, z / 5, 32) + .62 * noise(z, y);
        const kind = hue > .24 ? 1 : hue < -.21 ? 0 : 2;
        const r = (.34 + hash(i, j, 3) * .84) * (.95 + .46 * noise(z / 4, x / 4));
        records.push(kind, Math.round(x * 100), Math.round((y - r * .29) * 100), Math.round(z * 100),
          Math.round(hash(i, j, 7) * 628) / 100, Math.round(r * 100) / 100);
      }
    }
  }
  return m.save('headland');
}

// Fallen blocks and smaller chips form fans under the cliff and shoals around the point.
// Embed the bottom ring in the same height field the surf reads.
export function scree() {
  const m = new Mesh();
  const fans = [
    [-37, 11, 3.2], [-31, 8, 1.7], [-15, 5.6, 1.6], [-7, 5, 2.1],
    [-2, -1, 1.2], [-17, -16, 2.3], [-37, -36, 2.5], [-8, -84, 3.1],
    [-47, 23, 1.5], [-45, 31, 1.3], [-38, 45, .78], [-30, 52, .48],
    [-26, 57, .87], [-20, 64, .41], [-13, 73, .72],
  ];
  fans.forEach(([cx, cz, size], fan) => {
    for (let j = 0; j < 21; j++) {
      const random = k => hash(fan, j, k);
      const radius = size * (j === 0 ? 1 : .04 + .55 * random(1) ** 3);
      const x = cx + (random(2) - .5) * size * 6, z = cz + (random(3) - .5) * size * 3;
      const y = bed(x, z, section(z));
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
          m.add(x + dx, y + dy, z + dz, (x + dx + dy) / 6, (z + dz - dy) / 6, [value, value, value]);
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
