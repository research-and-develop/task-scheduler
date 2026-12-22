import { fileInfo } from './file-io.ts';

/**
 * A file read and parsed once, then reused until the file changes, judged by its mark (inode, size, modification
 * time) without reading it. After its own write, the store calls `wrote` with what it wrote, so the next call
 * reads nothing. A rename over the file, a write or a touch by anyone else changes the mark.
 */
export class CachedFile<T> {
    readonly #path: string;
    readonly #read: (path: string) => T | undefined;
    #mark: string | undefined;
    #inode = 0n;
    #value: T | undefined;

    constructor(path: string, read: (path: string) => T | undefined) {
        this.#path = path;
        this.#read = read;
    }

    /** The parsed file, or undefined if it doesn't exist. */
    get(): T | undefined {
        // The mark is taken before the read: if the file changes in between, the next mark won't match.
        const info = fileInfo(this.#path);
        if (info !== undefined && info.mark === this.#mark) return this.#value;
        this.forget();
        if (info === undefined) return undefined;
        this.#value = this.#read(this.#path);
        this.#mark = info.mark;
        this.#inode = info.inode;
        return this.#value;
    }

    /** The file now holds `value`, written by this process. */
    wrote(value: T): void {
        const info = fileInfo(this.#path);
        this.#mark = info?.mark;
        this.#inode = info?.inode ?? 0n;
        this.#value = value;
    }

    /**
     * This process set the modification time of the file it last got, which is now `value`. False if it was
     * another file by then (or that can't be told): the next `get` reads it.
     */
    touched(value: T): boolean {
        const inode = this.#inode;
        this.wrote(value);
        if (inode !== 0n && inode === this.#inode) return true;
        this.forget();
        return false;
    }

    /** Read the file again at the next `get`. */
    forget(): void {
        this.#mark = undefined;
        this.#inode = 0n;
        this.#value = undefined;
    }
}
