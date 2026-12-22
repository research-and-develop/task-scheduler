/** A process that claims a `FileStore` at an agreed moment (`file-claim-processes.test.ts` forks a few of them). */
import { FileStore } from '../../src/store/file-store.ts';

export interface ClaimOrder {
    readonly dir: string;
    readonly owner: string;
    /** Epoch ms: everybody claims at this moment. */
    readonly at: number;
}

export interface ClaimResult {
    /** `claim()` returned: from then on this process believes it holds the store. */
    readonly claimed: boolean;
    /** It could still renew and save a moment later. */
    readonly kept: boolean;
    readonly errors: readonly string[];
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Claims until this process or another one holds the store. */
async function claim({ dir, owner, at }: ClaimOrder): Promise<ClaimResult> {
    const store = new FileStore({ dir });
    const errors: string[] = [];
    let claimed = false;
    const request = () => ({ owner, now: Date.now(), expiresAfterMs: 30_000 });
    await pause(at - Date.now() - 5);
    while (Date.now() < at) {
        // spin: a timer would be milliseconds off
    }
    for (let tries = 0; tries < 100; tries++) {
        try {
            store.claim(request());
            claimed = true;
            await pause(20); // time for a late claim to land on top
            store.renew(request());
            store.saveTasks(request(), [{ name: owner, state: 1 }], []);
            return { claimed, kept: true, errors };
        } catch (error) {
            const message = String(error);
            errors.push(message);
            if (claimed || !message.includes('is claiming')) return { claimed, kept: false, errors };
            await pause(5 + Math.random() * 20);
        }
    }
    return { claimed, kept: false, errors };
}

process.on('message', (order: ClaimOrder) => void claim(order).then(result => process.send?.(result)));
process.send?.('ready');
