/** Three real processes claim one `FileStore` at the same moment, over and over. */
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ClaimOrder, ClaimResult } from '../helpers/claim-child.ts';

const CHILDREN = 3;
const ROUNDS = 20;
const root = mkdtempSync(join(tmpdir(), 'task-scheduler-claim-race-'));
const children: ChildProcess[] = [];

beforeAll(async () => {
    const script = join(import.meta.dirname, '../helpers/claim-child.ts');
    for (let i = 0; i < CHILDREN; i++) children.push(fork(script, [], { execArgv: [] }));
    await Promise.all(children.map(child => once(child, 'message')));
}, 30_000);

afterAll(async () => {
    await Promise.all(children.map(child => (child.kill() ? once(child, 'exit') : undefined)));
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** What the processes find: nothing, a lock a crash left behind, or a crashed holder's expired lease. */
const FOUND: Record<string, (dir: string, longAgo: number) => void> = {
    'an empty directory': () => {},
    'a stale claim lock': (dir, longAgo) => {
        writeFileSync(join(dir, 'claim.lock'), 'crashed');
        utimesSync(join(dir, 'claim.lock'), longAgo, longAgo);
    },
    'an expired lease': (dir, longAgo) => {
        const lease = { format: 'task-scheduler/file-store-lease', version: 1, owner: 'crashed', epoch: 3, expiresAfterMs: 30_000 };
        writeFileSync(join(dir, 'lease.json'), JSON.stringify(lease));
        utimesSync(join(dir, 'lease.json'), longAgo, longAgo);
    }
};

it.each(Object.keys(FOUND))('exactly one of three processes claims %s, every time', async name => {
    for (let round = 0; round < ROUNDS; round++) {
        const dir = join(root, `${name}-${round}`.replaceAll(' ', '-'));
        mkdirSync(dir);
        FOUND[name]?.(dir, Date.now() / 1000 - 60);
        const at = Date.now() + 30;
        const results = await Promise.all(
            children.map(async (child, i): Promise<ClaimResult> => {
                const answer = once(child, 'message');
                child.send({ dir, owner: `child-${i}`, at } satisfies ClaimOrder);
                return ((await answer) as [ClaimResult])[0];
            })
        );
        const seen = `round ${round}: ${JSON.stringify(results)}`;
        expect(results.filter(result => result.claimed), seen).toHaveLength(1);
        expect(results.filter(result => result.kept), seen).toHaveLength(1);
        expect(readdirSync(dir).sort(), seen).toEqual(['lease.json', 'state.json']);
    }
}, 60_000);
