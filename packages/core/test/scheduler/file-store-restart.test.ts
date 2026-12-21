import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { FileStore } from '../../src/store/file-store.ts';
import { createMemoryStateStore, simulateCrash } from '../../src/testing.ts';
import type { TaskDefinition } from '../../src/task/types.ts';
import { makePersistent, startPersistent } from '../helpers/persistence.ts';

const root = mkdtempSync(join(tmpdir(), 'task-scheduler-file-restart-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const freshDir = () => join(root, `store-${++dirs}`);

const MINUTE = 60_000;
const thrice: TaskDefinition = { name: 'thrice', schedule: { every: '1m', times: 3 }, action: () => 1 };

describe('restarting on a FileStore', () => {
    it('keeps counts and history across restarts, each on a new store instance', async () => {
        const dir = freshDir();
        const first = await startPersistent({ store: new FileStore({ dir }) }, [thrice]);
        await first.clock.advance(2 * MINUTE);
        await first.scheduler.stop();
        expect(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).tasks.thrice).toMatchObject({ runCount: 2, occurrences: 2 });

        const second = await startPersistent({ store: new FileStore({ dir }), clock: first.clock }, [thrice]);
        expect(second.messages('info')[0]).toMatch(new RegExp(`restored 1 from .*store-${dirs}.* \\(last saved`));
        await second.clock.advance(10 * MINUTE);
        expect(second.scheduler.get('thrice')).toMatchObject({ runCount: 3, status: 'done' });
        const history = await second.scheduler.history({ task: 'thrice' });
        // newest first; each scheduler numbers its runs from 1
        expect(history.runs.map(run => run.id)).toEqual(['run-1', 'run-2', 'run-1']);
        await second.scheduler.stop();
        expect(second.errors).toEqual([]);
    });

    it('takes over after a crash once the lease expired, and says so', async () => {
        const dir = freshDir();
        const first = await startPersistent({ store: new FileStore({ dir }) }, [thrice]);
        await first.clock.advance(MINUTE);
        await simulateCrash(first.scheduler);

        const waiting = makePersistent({ store: new FileStore({ dir }), clock: first.clock });
        waiting.scheduler.add(thrice);
        const started = waiting.scheduler.start();
        await waiting.clock.advance(40_000);
        await started;
        expect(waiting.messages('info')[0]).toMatch(/^waiting for the store: .* is held by /);
        expect(waiting.messages('warn')).toEqual([
            expect.stringMatching(/^took over .*store-\d+ from .+, which never gave it back \(it crashed or was killed\); its lease was last renewed \d+s ago$/)
        ]);
        expect(waiting.scheduler.get('thrice')?.runCount).toBe(1);
        await waiting.scheduler.stop();
    });

    it('does not warn after a clean stop, and the memory state store reports a takeover the same way', async () => {
        const dir = freshDir();
        const first = await startPersistent({ store: new FileStore({ dir }) }, [thrice]);
        await first.scheduler.stop();
        const second = await startPersistent({ store: new FileStore({ dir }), clock: first.clock }, [thrice]);
        expect(second.messages('warn')).toEqual([]);
        await second.scheduler.stop();

        const store = createMemoryStateStore();
        const crashed = await startPersistent({ store }, [thrice]);
        await simulateCrash(crashed.scheduler);
        await crashed.clock.advance(30_000);
        const next = await startPersistent({ store, clock: crashed.clock }, [thrice]);
        expect(next.messages('warn')).toEqual([expect.stringMatching(/^took over the in-memory state store from .*, which never gave it back/)]);
        await next.scheduler.stop();
    });

    it('makes start() reject with STORE_INVALID when state.json is unreadable', async () => {
        const dir = freshDir();
        const first = await startPersistent({ store: new FileStore({ dir }) }, [thrice]);
        await first.scheduler.stop();
        writeFileSync(join(dir, 'state.json'), '{ broken');
        const second = makePersistent({ store: new FileStore({ dir }), clock: first.clock });
        await expect(second.scheduler.add(thrice).start()).rejects.toMatchObject({ code: ErrorCode.STORE_INVALID });
        expect(second.scheduler.state).toBe('idle');
    });
});
