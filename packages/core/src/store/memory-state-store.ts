import { encodeState } from './encode-state.ts';
import { lockedError, mayClaim, type Lease } from './lease.ts';
import { MemoryStore, type MemoryStoreOptions } from './memory-store.ts';
import type { LeaseRequest, StateStore, StoreClaim, StoredTask } from './store.ts';

const LOCATION = 'the in-memory state store';

const leaseFor = ({ owner, now, expiresAfterMs }: LeaseRequest): Lease => ({ owner, renewedAt: now, expiresAfterMs });

/**
 * An in-memory state store, for tests: share one between two schedulers in turn to restart in one
 * process. It follows every rule of a real state store (leases, atomic saves) and passes `storeContract`.
 * Saved state goes through JSON, as it would on disk.
 */
export function createMemoryStateStore(options: MemoryStoreOptions = {}): StateStore {
    const history = new MemoryStore(options);
    const tasks = new Map<string, string>();
    let lease: Lease | undefined;
    let lastSavedAt: number | undefined;

    // The holder may renew and save even after its lease expired, as long as nobody else took it.
    const assertHolder = (request: LeaseRequest) => {
        if (lease?.owner !== request.owner) throw lockedError(lease, request, LOCATION);
    };

    return {
        recordRun: run => history.recordRun(run),
        listRuns: query => history.listRuns(query),
        claim(request): StoreClaim {
            if (!mayClaim(lease, request)) throw lockedError(lease, request, LOCATION);
            const previous = lease;
            lease = leaseFor(request);
            return {
                tasks: [...tasks].map(([name, json]): StoredTask => ({ name, state: JSON.parse(json) as unknown })),
                location: LOCATION,
                ...(lastSavedAt === undefined ? {} : { lastSavedAt }),
                ...(previous === undefined || previous.owner === request.owner ? {} : { tookOverFrom: { owner: previous.owner, renewedAt: previous.renewedAt } })
            };
        },
        renew(request) {
            assertHolder(request);
            lease = leaseFor(request);
        },
        saveTasks(request, put, remove) {
            assertHolder(request);
            // Serialize everything before changing anything, so a value that can't be saved changes nothing.
            const encoded = put.map(task => [task.name, encodeState(task.name, task.state)] as const);
            for (const name of remove) tasks.delete(name);
            for (const [name, json] of encoded) tasks.set(name, json);
            lastSavedAt = request.now;
        },
        release(owner) {
            if (lease?.owner === owner) lease = undefined;
        }
    };
}
