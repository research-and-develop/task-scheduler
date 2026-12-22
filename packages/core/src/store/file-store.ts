import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { ErrorCode, TaskSchedulerError } from '../errors.ts';
import type { StoreQuery } from '../run/query.ts';
import type { RunRecord } from '../run/types.ts';
import { CachedFile } from './file-cache.ts';
import { openDir, remove, removeStaleTemps, tempPath } from './file-io.ts';
import { FileHistory } from './file-history.ts';
import { readLease, renewLease, writeLease, type FileLease } from './file-lease.ts';
import { readState, writeState, type StateDoc } from './file-state.ts';
import { lockedError, mayClaim } from './lease.ts';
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

interface Files {
    readonly dir: string;
    readonly state: CachedFile<StateDoc>;
    readonly lease: CachedFile<FileLease>;
    readonly statePath: string;
    readonly leasePath: string;
    readonly runsPath: string;
}

/**
 * Keeps task state and run history in a directory, with only `node:fs`. One scheduler at a time holds it,
 * through a lease in `lease.json`. Every call is synchronous: a save blocks the event loop for a few
 * milliseconds, and writes happen in the order they're made. `state.json` is replaced atomically (a temp
 * file, a flush, a rename); history is appended to `runs.jsonl` and compacted as it grows.
 *
 * For a single small service. Between its check of the lease and its write there is a moment in which a
 * takeover can slip in; `SqliteStore` (`@research-and-develop/task-scheduler-store-sqlite`) closes it.
 */
export class FileStore implements StateStore {
    readonly #dirOption: string;
    /** For temp file names: unique per instance, so two writers never share one. */
    readonly #tag = `${process.pid}-${randomUUID().slice(0, 8)}`;
    readonly #historyLimit: number;
    readonly #flush: boolean;
    #files: Files | undefined;
    #history: FileHistory | undefined;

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

    recordRun(run: RunRecord): void {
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
        const lease = files.lease.get();
        if (!mayClaim(lease, request)) throw lockedError(lease, request, files.dir);
        const state = files.state.get();
        const epoch = Math.max(lease?.epoch ?? 0, state?.epoch ?? 0) + 1;
        const claimed: FileLease = { owner: request.owner, renewedAt: request.now, expiresAfterMs: request.expiresAfterMs, epoch };
        writeLease(files.leasePath, tempPath(files.dir, 'lease', this.#tag), claimed, this.#flush);
        files.lease.wrote(claimed);
        removeStaleTemps(files.dir);
        this.#runs().load(state?.nextSeq ?? 0, true);
        // `release` deletes the lease, so one that's still there belonged to a holder that crashed or was killed.
        const tookOver = lease !== undefined && lease.owner !== request.owner;
        return {
            tasks: [...(state?.tasks ?? [])].map(([name, value]): StoredTask => ({ name, state: value })),
            location: files.dir,
            ...(state === undefined ? {} : { lastSavedAt: state.savedAt }),
            ...(tookOver ? { tookOverFrom: { owner: lease.owner, renewedAt: lease.renewedAt } } : {})
        };
    }

    renew(request: LeaseRequest): void {
        const files = this.#open();
        const lease = this.#held(files, request);
        renewLease(files.leasePath, request.now);
        files.lease.wrote({ ...lease, renewedAt: request.now });
    }

    /**
     * Writes every task's state to `state.json` in one atomic step. Refuses (STORE_LOCKED) if another owner
     * holds the lease, or wrote `state.json` under a newer or equal epoch.
     */
    saveTasks(request: LeaseRequest, put: readonly StoredTask[], removed: readonly string[]): void {
        const files = this.#open();
        const lease = this.#held(files, request);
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

    /** Deletes `lease.json` if `owner` holds it, so the next start claims the store at once. */
    release(owner: string): void {
        const files = this.#open();
        if (files.lease.get()?.owner !== owner) return;
        remove(files.leasePath);
        files.lease.removed();
    }

    /** The lease, if `request.owner` holds it; STORE_LOCKED otherwise. */
    #held(files: Files, request: LeaseRequest): FileLease {
        const lease = files.lease.get();
        if (lease?.owner !== request.owner) throw lockedError(lease, request, files.dir);
        return lease;
    }

    #open(): Files {
        if (this.#files === undefined) {
            const dir = openDir(this.#dirOption);
            const statePath = join(dir, 'state.json');
            const leasePath = join(dir, 'lease.json');
            this.#files = {
                dir,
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
