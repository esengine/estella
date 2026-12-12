import { addPlugin, Camera, defineSystem, Input, Light, Mut, Playthrough, Query, Res, Time } from 'esengine';
import { AbbeyView, Firelight } from './components';

addPlugin({
    name: 'rose-abbey',
    build(app) {
        let elapsed = 0;
        const facts = { ready: false, shot: 1, lamps: 0, intensity: 0, frame: 0 };
        app.insertResource(Playthrough, { facts });

        app.addSystem(defineSystem([
            Res(Input), Res(Time), Query(Mut(Camera), AbbeyView), Query(Mut(Light), Firelight),
        ], (input, time, cameras, lamps) => {
            let pick = 0;
            for (let key = 1; key <= 4; key++) {
                if (input.isKeyPressed(`Digit${key}`)) pick = key;
            }
            if (input.isKeyPressed('Home')) pick = 1;
            if (input.isKeyPressed('ArrowLeft')) pick = (facts.shot + 2) % 4 + 1;
            if (input.isKeyPressed('ArrowRight') || input.isKeyPressed('Space') || input.isMouseButtonPressed(0)) {
                pick = facts.shot % 4 + 1;
            }
            if (pick) {
                for (const [, camera, view] of cameras) {
                    camera.priority = view.key === pick ? 10 : 0;
                    if (camera.priority === 10) facts.shot = view.key;
                }
            }

            elapsed += time.delta;
            facts.lamps = 0;
            facts.intensity = 0;
            for (const [, light, flame] of lamps) {
                const t = elapsed + flame.phase;
                light.intensity = flame.intensity * (1 + 0.055 * Math.sin(7 * t)
                    + 0.032 * Math.sin(13.4 * t) + 0.022 * Math.sin(22.7 * t));
                facts.lamps++;
                facts.intensity += light.intensity;
            }
            facts.frame++;
            facts.ready = facts.lamps > 0;
        }, { name: 'AbbeyLightAndViews' }));
    },
});
