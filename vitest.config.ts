import { defineConfig } from 'vitest/config';

// The scheduler works in local wall-clock time. The main project pins UTC so
// results don't depend on the machine; the DST projects re-run the *.dst tests
// under real time zones (each file guards that its zone is actually applied).
const DST_ZONES = ['America/New_York', 'Australia/Sydney', 'Australia/Lord_Howe', 'Asia/Kolkata'];

export default defineConfig({
    test: {
        projects: [
            {
                // "The suite is the linter": repo rules as tests (scripts/guards, see AGENTS.md)
                test: {
                    name: 'guards',
                    root: '.',
                    include: ['scripts/guards/**/*.test.ts']
                }
            },
            {
                test: {
                    name: 'core',
                    root: './packages/core',
                    include: ['test/**/*.test.ts'],
                    exclude: ['**/node_modules/**', 'test/**/*.dst.test.ts'],
                    env: { TZ: 'UTC' }
                }
            },
            ...DST_ZONES.map(zone => ({
                test: {
                    name: `core:dst:${zone}`,
                    root: './packages/core',
                    include: ['test/**/*.dst.test.ts'],
                    env: { TZ: zone }
                }
            }))
        ]
    }
});
