import { sleepSync } from '../time/sleep-sync.ts';

/** Tries of one file operation, and the pause between them: at most about 0.3 s of blocking. */
export const FS_TRIES = 10;
export const FS_RETRY_MS = 30;

/** What Windows reports while another process has the file open, or while a deleted file is still going away. */
const BUSY = new Set<unknown>(['EPERM', 'EBUSY', 'EACCES']);

export const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

/** Whether the operation may work in a moment. On other systems an open file blocks nothing, so these codes are final. */
export function isBusy(error: unknown, platform: string = process.platform): boolean {
    return platform === 'win32' && BUSY.has(codeOf(error));
}

export interface RetryOptions {
    readonly sleep?: (ms: number) => void;
    readonly platform?: string;
}

/**
 * Runs a file operation, trying again while the file is busy. On Windows, antivirus, a backup, an indexer or an
 * editor opens files for a moment, and a rename, delete or read fails meanwhile. `operation` must be safe to repeat.
 */
export function retrying<T>(operation: () => T, options: RetryOptions = {}): T {
    const { sleep = sleepSync, platform = process.platform } = options;
    for (let tries = 1; tries < FS_TRIES; tries++) {
        try {
            return operation();
        } catch (error) {
            if (!isBusy(error, platform)) throw error;
            sleep(FS_RETRY_MS);
        }
    }
    return operation();
}
