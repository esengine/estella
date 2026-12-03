// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    rippleKernel.ts
 * @brief   The convolution kernels that give the ripple grid water's dispersion: a short wave runs at its own speed, not the long one's.
 *
 * @details Small waves on water travel as gravity and surface tension say: omega^2 = g k + (sigma / rho) k^3 (deep water). The plain wave
 *          equation runs every length at one speed, so a drop spreads as one ring that keeps its shape, like a drum; on water it spreads as
 *          a train of rings, the short ones out in front, and a moving body leaves a wedge of crests (Kelvin's) rather than a cone. Stepping
 *          the grid by h' = 2h - h_ - dt^2 omega^2(k) h needs the operators |k| and |k|^3 on the grid: radially symmetric kernels whose
 *          spectra are those (iWave's idea, Tessendorf 2004), here fitted by least squares over the disc of wave numbers the grid holds,
 *          windowed toward the grid's limit so the square stencil does not show, and summing to nothing so still water stays still.
 *
 *          One kernel set is used by the GPU passes (rippleGpu.ts, written into the shader as constants) and by RippleField, the CPU
 *          reference the passes are checked against cell for cell.
 */

/** A kernel: its radius, and its weight at each offset (i, j) with 0 <= i <= j <= radius (the rest by symmetry). */
export interface RippleKernel {
    radius: number;
    /** By `kernelIndex(i, j)`. */
    weights: Float64Array;
    /** The largest the kernel's spectrum reaches over the grid's wave numbers: what bounds a stable step. */
    peak: number;
}

/** Where (i, j), 0 <= i <= j <= radius, is kept. */
export function kernelIndex(i: number, j: number): number {
    const a = Math.min(Math.abs(i), Math.abs(j)), b = Math.max(Math.abs(i), Math.abs(j));
    return (b * (b + 1)) / 2 + a;
}

/** How many offsets of each kind (0,0), (0,j), (i,i), (i,j) a weight stands for. */
function multiplicity(i: number, j: number): number {
    if (i === 0 && j === 0) return 1;
    if (i === 0 || i === j) return 4;
    return 8;
}

/** The kernel's spectrum at wave number (kx, ky) in radians a cell. */
export function kernelSpectrum(kernel: RippleKernel, kx: number, ky: number): number {
    let sum = 0;
    for (let j = 0; j <= kernel.radius; j++) {
        for (let i = 0; i <= j; i++) {
            const w = kernel.weights[kernelIndex(i, j)]!;
            // The symmetric copies of (i, j): sum of cos(i kx) cos(j ky) over the sign and swap of i and j.
            const c = i === j
                ? Math.cos(i * kx) * Math.cos(j * ky)
                : (Math.cos(i * kx) * Math.cos(j * ky) + Math.cos(j * kx) * Math.cos(i * ky)) / 2;
            sum += w * multiplicity(i, j) * c;
        }
    }
    return sum;
}

/** The window: what the fit asks for falls off toward the grid's limit (pi), past which the square stencil cannot be round. */
function rippleWindow(k: number): number {
    const x = k / (0.75 * Math.PI);
    return Math.exp(-(x ** 4));
}

/** Solves the symmetric system A x = b in place (Gaussian elimination with partial pivoting). */
function solve(a: Float64Array[], b: Float64Array): Float64Array {
    const n = b.length;
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
        [a[c], a[p]] = [a[p]!, a[c]!];
        [b[c], b[p]] = [b[p]!, b[c]!];
        const d = a[c]![c]! || 1e-300;
        for (let r = c + 1; r < n; r++) {
            const f = a[r]![c]! / d;
            if (!f) continue;
            for (let k = c; k < n; k++) a[r]![k]! -= f * a[c]![k]!;
            b[r]! -= f * b[c]!;
        }
    }
    const x = new Float64Array(n);
    for (let r = n - 1; r >= 0; r--) {
        let s = b[r]!;
        for (let k = r + 1; k < n; k++) s -= a[r]![k]! * x[k]!;
        x[r] = s / (a[r]![r]! || 1e-300);
    }
    return x;
}

const cache = new Map<string, RippleKernel>();

/** The weight of a full kernel's offset (i, j), any signs. */
function weightAt(kernel: RippleKernel, i: number, j: number): number {
    return Math.max(Math.abs(i), Math.abs(j)) > kernel.radius ? 0 : kernel.weights[kernelIndex(i, j)]!;
}

/** The largest the spectrum of `kernel` reaches over the square of wave numbers. */
function spectrumPeak(kernel: RippleKernel): number {
    const steps = 48;
    let peak = 0;
    for (let a = 0; a <= steps; a++) {
        for (let b = 0; b <= steps; b++) peak = Math.max(peak, kernelSpectrum(kernel, (a / steps) * Math.PI, (b / steps) * Math.PI));
    }
    return peak;
}

/**
 * The kernel whose spectrum is |k|^power (radians a cell) under the window: 1 for gravity's |k|, of `radius`; 3 for surface tension's,
 * that kernel convolved with the five-point Laplacian (whose spectrum is k^2 near 0 exactly), so of `radius` + 1 and the right shape for
 * long waves, which no fit of |k|^3 alone gets (it is too small there to weigh). Made once and kept.
 */
export function rippleKernel(radius: number, power: 1 | 3): RippleKernel {
    const key = `${radius}:${power}`;
    const held = cache.get(key);
    if (held) return held;
    if (power === 3) {
        const g = rippleKernel(radius, 1);
        const r = radius + 1;
        const weights = new Float64Array(kernelIndex(r, r) + 1);
        // (G * L)(i, j) = 4 G(i, j) - G(i-1, j) - G(i+1, j) - G(i, j-1) - G(i, j+1).
        for (let j = 0; j <= r; j++) {
            for (let i = 0; i <= j; i++) {
                weights[kernelIndex(i, j)] = 4 * weightAt(g, i, j) - weightAt(g, i - 1, j) - weightAt(g, i + 1, j)
                    - weightAt(g, i, j - 1) - weightAt(g, i, j + 1);
            }
        }
        const kernel: RippleKernel = { radius: r, weights, peak: 0 };
        kernel.peak = spectrumPeak(kernel);
        cache.set(key, kernel);
        return kernel;
    }
    const count = kernelIndex(radius, radius) + 1;
    const basis = (kx: number, ky: number): Float64Array => {
        const row = new Float64Array(count);
        for (let j = 0; j <= radius; j++) {
            for (let i = 0; i <= j; i++) {
                const c = i === j ? Math.cos(i * kx) * Math.cos(j * ky)
                    : (Math.cos(i * kx) * Math.cos(j * ky) + Math.cos(j * kx) * Math.cos(i * ky)) / 2;
                row[kernelIndex(i, j)] = multiplicity(i, j) * c;
            }
        }
        return row;
    };
    const ata = Array.from({ length: count }, () => new Float64Array(count));
    const atb = new Float64Array(count);
    const add = (row: Float64Array, target: number, weight: number): void => {
        for (let r = 0; r < count; r++) {
            atb[r]! += weight * row[r]! * target;
            for (let c = 0; c < count; c++) ata[r]![c]! += weight * row[r]! * row[c]!;
        }
    };
    // Samples over the quarter of the square of wave numbers (the spectrum is even in each): the disc the grid holds round, and the corners
    // past it asked for the window's nothing, so they do not ring.
    const steps = 48;
    for (let a = 0; a <= steps; a++) {
        for (let b = 0; b <= steps; b++) {
            const kx = (a / steps) * Math.PI, ky = (b / steps) * Math.PI;
            const k = Math.hypot(kx, ky);
            const target = k <= Math.PI ? k * rippleWindow(k) : 0;
            // Weighed by the share it is wrong by, not the amount: a long wave's spectrum is small, and its speed is the root of it.
            add(basis(kx, ky), target, k <= Math.PI ? 1 / Math.max(k, 0.15) ** 2 : 0.25);
        }
    }
    // Still water stays still: the spectrum is 0 at k = 0, held hard.
    add(basis(0, 0), 0, 1e6);
    const weights = solve(ata, atb);
    const kernel: RippleKernel = { radius, weights, peak: 0 };
    // A fit dips below 0 near the grid's limit along an axis, and there the leapfrog grows a wave instead of carrying it. Add the least
    // multiple of the five-point Laplacian (whose spectrum is never below 0, and k^2 near 0, so the long waves barely feel it) that lifts
    // every wave number to 0 or more.
    let lift = 0;
    for (let a = 0; a <= 96; a++) {
        for (let b = 0; b <= 96; b++) {
            const kx = (a / 96) * Math.PI, ky = (b / 96) * Math.PI;
            const laplace = 4 - 2 * Math.cos(kx) - 2 * Math.cos(ky);
            const v = kernelSpectrum(kernel, kx, ky);
            if (v < 0 && laplace > 1e-9) lift = Math.max(lift, -v / laplace);
        }
    }
    if (lift > 0) {
        lift *= 1.02;
        weights[kernelIndex(0, 0)]! += 4 * lift;
        weights[kernelIndex(0, 1)]! -= lift;
    }
    kernel.peak = spectrumPeak(kernel);
    cache.set(key, kernel);
    return kernel;
}

/** Water's surface tension over its density, m^3/s^2 (sigma = 0.0728 N/m, rho = 1000 kg/m^3). */
export const WATER_SURFACE_TENSION = 7.28e-5;

/**
 * What one substep of `h` seconds asks of the two kernels on a grid of `cell` world units, for ripples whose crests a wave eight cells long
 * carries at `speed` world units a second: the gravity and the surface tension of the project's water, both scaled by one factor so that
 * wave runs at `speed` (an author's speed sets the pace; the waves' lengths still run at the speeds water gives them). `gravity` is in world
 * units a second squared, `metre` world units a metre.
 */
export function rippleCoefficients(cell: number, speed: number, gravity: number, metre: number): { g: number; tension: number } {
    const tension = WATER_SURFACE_TENSION * metre ** 3;
    const k = (2 * Math.PI) / (8 * cell);
    const natural = Math.sqrt(gravity / k + tension * k);
    const scale = (Math.max(speed, 1e-6) / Math.max(natural, 1e-9)) ** 2;
    return { g: gravity * scale, tension: tension * scale };
}

/** The longest substep the grid takes: three quarters of the most the leapfrog scheme stays stable at, and never more than a frame. */
export function rippleSubstep(cell: number, g: number, tension: number, radius: number): number {
    const k1 = rippleKernel(radius, 1), k3 = rippleKernel(radius, 3);
    const most = (g / cell) * k1.peak + (tension / cell ** 3) * k3.peak;
    return Math.min(Math.sqrt((4 * 0.75) / Math.max(most, 1e-12)), 1 / 60);
}

/** The radius of the |k| kernel the ripple grids step with: 9 by 9 reads a substep, and its |k|^3 partner the Laplacian of those. */
export const RIPPLE_KERNEL_RADIUS = 4;

/**
 * How much of a cell's height a substep keeps for being near the window's edge: 1 inside a band of an eighth of the window (at most 8
 * cells), falling off across it, 0 on the edge itself. A wave that reaches the band is damped over its width instead of meeting a wall
 * and coming back. The GPU passes compute the same (rippleGpu.ts).
 */
export function rippleSponge(i: number, j: number, n: number): number {
    const d = Math.min(i, j, n - 1 - i, n - 1 - j);
    if (d <= 0) return 0;
    const band = Math.max(Math.min(8, Math.floor(n / 8)), 1);
    const ramp = Math.min(Math.max((band - d) / band, 0), 1);
    return 1 - 0.25 * ramp * ramp;
}
