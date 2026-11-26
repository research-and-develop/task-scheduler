import { defineConfig } from 'vitest/config';

// The scheduler works in local time, and the tests express dates in UTC.
// Pin the timezone so results don't depend on the machine running them.
process.env.TZ = 'UTC';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['tests/**/*.test.ts']
    }
});
