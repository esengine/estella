export const MAP_WIDTH = 128;
export const MAP_HEIGHT = 88;
export const CELL = 24;
export const CORE_X = Math.floor(MAP_WIDTH / 2);
export const CORE_Y = Math.floor(MAP_HEIGHT / 2);
export const MEADOW = 1;
export const SHALE = 5;
export const PINES = 6;
export const WATER = 7;
export const BANK = 8;

export const within = (x: number, y: number) => x >= 0 && x < MAP_WIDTH && y >= 0 && y < MAP_HEIGHT;
export const cellIndex = (x: number, y: number) => y * MAP_WIDTH + x;
export const cellX = (index: number) => index % MAP_WIDTH;
export const cellY = (index: number) => Math.floor(index / MAP_WIDTH);
export const plotCenter = (x: number, y: number) => ({ x: (x + .5) * CELL, y: -(y + .5) * CELL, z: 0 });
export const neighbors = (x: number, y: number) => [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];

function hash(seed: number, x: number, y: number): number {
    let n = (seed ^ Math.imul(x, 0x1b873593) ^ Math.imul(y, 0x85ebca6b)) >>> 0;
    n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
    n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
    return ((n ^ (n >>> 16)) >>> 0) / 0x100000000;
}

function smooth(seed: number, x: number, y: number, scale: number): number {
    const ix = Math.floor(x / scale), iy = Math.floor(y / scale);
    const fx = x / scale - ix, fy = y / scale - iy;
    const wx = fx * fx * (3 - 2 * fx), wy = fy * fy * (3 - 2 * fy);
    const left = hash(seed, ix, iy) * (1 - wy) + hash(seed, ix, iy + 1) * wy;
    const right = hash(seed, ix + 1, iy) * (1 - wy) + hash(seed, ix + 1, iy + 1) * wy;
    return left * (1 - wx) + right * wx;
}

export function generateTerrain(seed: number): Uint16Array {
    const map = new Uint16Array(MAP_WIDTH * MAP_HEIGHT);
    const bend = hash(seed, 13, 0) * 22;
    for (let y = 0; y < MAP_HEIGHT; y++) {
        for (let x = 0; x < MAP_WIDTH; x++) {
            const dx = Math.abs(x - CORE_X), dy = Math.abs(y - CORE_Y);
            const protectedSite = dx < 12 && dy < 10;
            const h = smooth(seed, x, y, 13) * .75 + smooth(seed + 31, x, y, 5) * .25;
            const waterline = MAP_HEIGHT * .79 + Math.sin(x * .068 + bend) * 8 + Math.sin(x * .17 + bend) * 2.2;
            const bank = Math.abs(y - waterline);
            let tile = MEADOW + Math.floor(hash(seed + 5, x, y) * 4);
            if (!protectedSite) {
                if (bank < 2.2) tile = WATER;
                else if (bank < 3.7) tile = BANK;
                else if (h > .76 || x < 3 || x >= MAP_WIDTH - 3) tile = SHALE;
                else if (h < .34) tile = PINES;
            }
            map[cellIndex(x, y)] = tile;
        }
    }
    return map;
}

export function walkable(tile: number): boolean {
    return tile >= MEADOW && tile !== SHALE && tile !== PINES && tile !== WATER;
}

export function terrainDigest(terrain: Uint16Array): number {
    let checksum = 2166136261;
    for (const tile of terrain) checksum = Math.imul(checksum ^ tile, 16777619);
    return checksum >>> 0;
}

export function tiledMap(seed: number, terrain: Uint16Array, image: string): Record<string, unknown> {
    return {
        type: 'map', version: '1.10', tiledversion: '1.11.0', orientation: 'orthogonal',
        renderorder: 'right-down', infinite: false, width: MAP_WIDTH, height: MAP_HEIGHT,
        tilewidth: CELL, tileheight: CELL, nextlayerid: 2, nextobjectid: 1,
        properties: [{ name: 'seed', type: 'int', value: seed }],
        tilesets: [{ firstgid: 1, name: 'Basin ground', image, imagewidth: 192, imageheight: 24,
            tilewidth: CELL, tileheight: CELL, columns: 8, tilecount: 8,
            tiles: [SHALE, PINES, WATER].map(gid => ({
                id: gid - 1, properties: [{ name: 'walkable', type: 'bool', value: false }],
            })) }],
        layers: [{ id: 1, name: 'Basin ground', type: 'tilelayer', x: 0, y: 0, width: MAP_WIDTH,
            height: MAP_HEIGHT, opacity: 1, visible: true, data: Array.from(terrain) }],
    };
}
