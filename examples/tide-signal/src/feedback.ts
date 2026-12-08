import {
    CameraDirector, defineSystem, EventReader, Mut, Particle, ParticleEmitter, Query,
    Res, ResMut, shakeCamera, Transform, UICameraInfo, UIVisual,
} from 'esengine';
import { CameraAnchor, FeedbackEmitter, Meter, Runner, Wave } from './components';
import { DECK_ART, Impact, Run } from './run';

export const effects = defineSystem([
    EventReader(Impact), Query(ParticleEmitter, FeedbackEmitter), Res(Particle), Res(CameraDirector), ResMut(Run),
], (impacts, emitters, particles, camera, run) => {
    const state = run.get();
    if (state.mode === 'ready') return;
    const styles = emitters.toArray();
    const allowsShake = !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let count = 0;
    let shake = 0;
    for (const impact of impacts) {
        if (impact.kind === 'hurt') shake = 4;
        else if (impact.kind === 'dash') shake = Math.max(shake, 1.5);
        if (count >= 14 && impact.kind === 'hit') continue;
        const kind = impact.kind === 'trail' ? 'dash' : impact.kind;
        const emitter = styles.find(([, , style]) => style.kind === kind);
        if (!emitter) continue;
        state.particles += particles.emitAt(emitter[0], impact.count, { x: impact.x, y: impact.y, z: 0 }, {
            velocity: { x: impact.vx, y: impact.vy, z: 0 },
        });
        if (impact.kind === 'hit') count++;
    }
    if (shake > 0 && allowsShake) shakeCamera(camera, { amplitude: shake, duration: 0.15, frequency: 29 });
}, { name: 'TideSignalCombatFeedback' });

export const meters = defineSystem([
    Query(Mut(UIVisual), Meter), Query(Wave), Res(Run),
], (items, waves, state) => {
    const duration = waves.single()?.[1].seconds ?? 75;
    for (const [, visual, meter] of items) {
        switch (meter.kind) {
            case 'wave': visual.fillAmount = Math.max(0, 1 - state.elapsed / duration); break;
            case 'energy': visual.fillAmount = state.charge / (2 + state.level); break;
            case 'dash': visual.fillAmount = 1 - state.dashCooldown / 1.15; break;
            case 'hull':
                visual.color.a = state.hp > meter.index ? 1 : 0.12;
                break;
            case 'banner': visual.color.a = state.mode === 'running' ? 0 : 0.94; break;
            case 'hurt': visual.color.a = Math.max(0, state.hurt - 1.14) * 1.4; break;
        }
    }
}, { name: 'TideSignalMeters' });


export const followAnchor = defineSystem([
    Query(Transform, Runner), Query(Mut(Transform), CameraAnchor), Res(UICameraInfo),
], (players, anchors, screen) => {
    const player = players.single()?.[1].position;
    if (!player) return;
    // The renderer supplies the fitted orthographic span, including on
    // ultrawide and narrow viewports. Keep the shot within the painted water.
    const halfWidth = screen.valid ? (screen.worldRight - screen.worldLeft) / 2 : 480;
    const halfHeight = screen.valid ? (screen.worldTop - screen.worldBottom) / 2 : 270;
    const edgeX = Math.max(0, DECK_ART.width / 2 - halfWidth - 10);
    const edgeY = Math.max(0, DECK_ART.height / 2 - halfHeight - 10);
    for (const [, anchor] of anchors) {
        anchor.position.x = Math.max(-edgeX, Math.min(edgeX, player.x));
        anchor.position.y = Math.max(-edgeY, Math.min(edgeY, player.y));
    }
}, { name: 'TideSignalCameraAnchor' });
