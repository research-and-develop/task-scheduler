import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';
import { CachedFile } from './file-cache.ts';
import { claimLease, isLeaseOf, releaseLease, type ClaimFiles, type LeaseIdentity } from './file-claim.ts';
import { openDir, tempPath } from './file-io.ts';
import { FileHistory } from './file-history.ts';
import { readLease, renewLease, type FileLease } from './file-lease.ts';
import { readState, writeState, type StateDoc } from './file-state.ts';
import { lockedError } from './lease.ts';
import type { MemoryStoreOptions } from './memory-store.ts';
import { parseHistoryLimit } from './run-index.ts';
import type { LeaseRequest, StateStore, StoreClaim, StorePage, StoredTask } from './store.ts';

export interface FileStoreOptions extends MemoryStoreOptions {
    /** The directory for `state.json`, `runs.jsonl` and `lease.json`. Created if missing. */
    dir: string;
    /**
     * Flush every save to disk before going on (fsync), default true. `false` makes writes much faster, for
     * tests and data on a RAM disk: a crash of the process loses nothing, but a power cut can lose the last
     * saves or leave a file unreadable.
     */
    flush?: boolean;
}

interface Files extends ClaimFiles {
    readonly state: CachedFile<StateDoc>;
    readonly lease: CachedFile<FileLease>;
    readonly statePath: string;
    readonly runsPath: string;
}

/**
 * Keeps task state and run history in a directory, with only `node:fs`. One scheduler at a time holds it,
 * through a lease in `lease.json`. Every call is synchronous: a save blocks the event loop for a few
 * milliseconds, and writes happen in the order they're made. `state.json` is replaced atomically (a temp
 * file, a flush, a rename); history is appended to `runs.jsonl` and compacted as it grows.
 *
 * For a single small service. Claims take turns through `claim.lock`, so two schedulers starting together can't
 * both hold the store. What files can't rule out is a process frozen for over 10 s at the very moment it writes the
 * lease or a save: another one may take over meanwhile, and the late write lands on top. The new holder then notices
 * at its next renewal, at most 10 s later. `SqliteStore` (`@research-and-develop/task-scheduler-store-sqlite`)
 * checks and writes in one transaction, so it has no such moment.
 */
export class FileStore implements StateStore {
    readonly #dirOption: string;
    /** For temp file names: unique per instance, so two writers never share one. */
    readonly #tag = `${process.pid}-${randomUUID().slice(0, 8)}`;
    readonly #historyLimit: number;
    readonly #flush: boolean;
    #files: Files | undefined;
    #history: FileHistory | undefined;
    /** The last claim this instance made, also after it released or lost it. Undefined for a store that never claimed. */
    #claim: LeaseIdentity | undefined;
    /** The scheduler's last request: what a call that comes without one measures the lease on. */
    #request: LeaseRequest | undefined;

    constructor(options: FileStoreOptions) {
        if (typeof options?.dir !== 'string' || options.dir === '') {
            throw new TypeError('FileStore needs a directory: new FileStore({ dir: "./data/scheduler" })');
        }
        this.#dirOption = resolve(options.dir);
        this.#historyLimit = parseHistoryLimit(options.historyLimit);
        this.#flush = options.flush ?? true;
    }

    /** The directory, resolved. */
    get dir(): string {
        return this.#files?.dir ?? this.#dirOption;
    }

    /**
     * Appends the run to `runs.jsonl`. After a claim, only while this store holds the lease (STORE_LOCKED otherwise):
     * two writers would reuse sequence numbers, and one's compaction would drop the other's runs.
     */
    recordRun(run: RunRecord): void {
        if (this.#claim !== undefined && this.#request !== undefined) this.#held(this.#open(), this.#request);
        this.#runs().record(run, () => this.#open().state.get()?.nextSeq ?? 0);
    }

    listRuns(query: StoreQuery): StorePage {
        return this.#runs().list(query);
    }

    /**
     * Takes the lease if it's free, expired or already `request.owner`'s, and returns the stored tasks. Fails
     * with STORE_LOCKED while another owner's lease is live, STORE_INVALID for a file it can't read, and
     * INTERNAL (with the path) if the directory can't be written.
     */
    claim(request: LeaseRequest): StoreClaim {
        const files = this.#open();
        const { lease: claimed, previous, state } = claimLease(files, request);
        this.#claim = claimed;
        this.#request = request;
        this.#runs().load(state?.nextSeq ?? 0, true);
        // `release` deletes the lease, so one that's still there belonged to a holder that crashed or was killed.
        const tookOver = previous !== undefined && previous.owner !== request.owner;
        return {
            tasks: [...(state?.tasks ?? [])].map(([name, value]): StoredTask => ({ name, state: value })),
            location: files.dir,
            ...(state === undefined ? {} : { lastSavedAt: state.savedAt }),
            ...(tookOver ? { tookOverFrom: { owner: previous.owner, renewedAt: previous.renewedAt } } : {})
        };
    }

    /** Sets the lease's modification time. STORE_LOCKED if the lease isn't this store's, before that or after. */
    renew(request: LeaseRequest): void {
        const files = this.#open();
        const lease = this.#held(files, request);
        renewLease(files.leasePath, request.now);
        // Another scheduler may have taken over in between: then that was its lease, which the touch did no harm.
        if (!files.lease.touched({ ...lease, renewedAt: request.now })) this.#held(files, request);
        this.#request = request;
    }

    /**
     * Writes every task's state to `state.json` in one atomic step. Refuses (STORE_LOCKED) if another owner
     * holds the lease, or wrote `state.json` under a newer or equal epoch.
     */
    saveTasks(request: LeaseRequest, put: readonly StoredTask[], removed: readonly string[]): void {
        const files = this.#open();
        const lease = this.#held(files, request);
        this.#request = request;
        const current = files.state.get();
        if (current !== undefined && current.owner !== request.owner && current.epoch >= lease.epoch) {
            throw new TaskSchedulerError(
                ErrorCode.STORE_LOCKED,
                `${files.statePath} was saved by ${current.owner} (epoch ${current.epoch}) after this scheduler claimed the store (epoch ${lease.epoch})`
            );
        }
        const tasks = new Map(current?.tasks);
        for (const name of removed) tasks.delete(name);
        for (const task of put) tasks.set(task.name, task.state);
        const doc: StateDoc = {
            savedAt: request.now,
            owner: request.owner,
            epoch: lease.epoch,
            nextSeq: Math.max(this.#runs().nextSeq, current?.nextSeq ?? 0),
            tasks,
            unknown: current?.unknown ?? {}
        };
        writeState(files.statePath, tempPath(files.dir, 'state', this.#tag), doc, this.#flush);
        files.state.wrote(doc);
    }

    /**
     * Deletes `lease.json` if `owner` claimed it through this store, so the next start claims the store at once.
     * Throws STORE_LOCKED if another scheduler keeps the claim lock; the lease then expires on its own.
     */
    release(owner: string): void {
        if (this.#claim?.owner !== owner || this.#request === undefined) return;
        releaseLease(this.#open(), this.#claim, this.#request.now);
    }

    /** The lease, if this store holds it for `request.owner`; STORE_LOCKED otherwise. */
    #held(files: Files, request: LeaseRequest): FileLease {
        const lease = files.lease.get();
        if (request.owner !== this.#claim?.owner || !isLeaseOf(lease, this.#claim)) throw lockedError(lease, request, files.dir);
        return lease;
    }

    #open(): Files {
        if (this.#files === undefined) {
            const dir = openDir(this.#dirOption);
            const statePath = join(dir, 'state.json');
            const leasePath = join(dir, 'lease.json');
            this.#files = {
                dir,
                tag: this.#tag,
                flush: this.#flush,
                statePath,
                leasePath,
                runsPath: join(dir, 'runs.jsonl'),
                state: new CachedFile(statePath, readState),
                lease: new CachedFile(leasePath, readLease)
            };
        }
        return this.#files;
    }

    #runs(): FileHistory {
        if (this.#history === undefined) {
            const files = this.#open();
            this.#history = new FileHistory(files.runsPath, tempPath(files.dir, 'runs', this.#tag), this.#historyLimit, this.#flush);
        }
        return this.#history;
    }
}
