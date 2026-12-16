import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
    test: {
        include: ['tests/**/*.test.ts'],
        environment: 'node',
        // The compiler owns no engine; every test file runs against the small
        // one in fixtureEngine.ts, installed before the file is imported.
        setupFiles: ['tests/fixtureEngine.ts'],
        globalSetup: ['tests/globalSetup.ts'],
    },
    resolve: {
        alias: {
            esengine: fileURLToPath(new URL('./tests/stubs/esengine.ts', import.meta.url)),
        },
    },
});
