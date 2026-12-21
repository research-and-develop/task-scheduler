import { fileMark } from './file-io.ts';

/**
 * A file read and parsed once, then reused until the file changes, judged by `fileMark` (inode, size,
 * modification time) without reading it. After its own write, the store calls `wrote` with what it wrote, so
 * the next call reads nothing. A rename over the file, a write or a touch by anyone else changes the mark.
 */
export class CachedFile<T> {
    readonly #path: string;
    readonly #read: (path: string) => T | undefined;
    #mark: string | undefined;
    #value: T | undefined;

    constructor(path: string, read: (path: string) => T | undefined) {
        this.#path = path;
        this.#read = read;
    }

    /** The parsed file, or undefined if it doesn't exist. */
    get(): T | undefined {
        // The mark is taken before the read: if the file changes in between, the next mark won't match.
        const mark = fileMark(this.#path);
        if (mark !== undefined && mark === this.#mark) return this.#value;
        this.#mark = undefined;
        const value = mark === undefined ? undefined : this.#read(this.#path);
        this.#mark = mark;
        this.#value = value;
        return value;
    }

    /** The file now holds `value`, written by this process. */
    wrote(value: T): void {
        this.#mark = fileMark(this.#path);
        this.#value = value;
    }

    /** The file was deleted by this process. */
    removed(): void {
        this.#mark = undefined;
        this.#value = undefined;
    }
}
