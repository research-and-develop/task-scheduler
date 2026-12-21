import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

/** Packages that use core test it from source, so a local run never uses a stale dist/ and there is one copy of core. */
const CORE_FROM_SOURCE = [
    { find: /^@research-and-develop\/task-scheduler\/testing$/, replacement: join(import.meta.dirname, 'packages/core/src/testing.ts') },
    { find: /^@research-and-develop\/task-scheduler$/, replacement: join(import.meta.dirname, 'packages/core/src/index.ts') }
];

// The scheduler works in local wall-clock time. The main project pins UTC so
// results don't depend on the machine; the DST projects re-run the *.dst tests
// under real time zones (each file guards that its zone is actually applied).
const DST_ZONES = ['America/New_York', 'Australia/Sydney', 'Australia/Lord_Howe', 'Asia/Kolkata'];

export default defineConfig({
    test: {
        projects: [
            {
                // "The suite is the linter": repo rules as tests (scripts/guards, see docs/development/testing.md)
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
            {
                resolve: { alias: CORE_FROM_SOURCE },
                test: {
                    name: 'store-sqlite',
                    root: './packages/store-sqlite',
                    include: ['test/**/*.test.ts'],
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
