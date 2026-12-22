import type { TaskTrigger } from '../types.ts';
import { boundsKeyV1, triggerKeyV1 } from './v1.ts';

/** One version of the keys. */
export interface KeyWriter {
    /**
     * What triggers a task, leaving out the schedule's bounds (`from`, `until`, `times`): its schedule, or its
     * parents, fan-in and `when`. Equal keys mean the same trigger.
     */
    readonly triggerKey: (trigger: TaskTrigger) => string;
    /** The schedule's bounds alone. */
    readonly boundsKey: (trigger: TaskTrigger) => string;
}

/**
 * Every version ever released, version 1 first; the last one is written. An older one stays, so an entry it
 * wrote can still be compared: a change of key format never looks like a changed trigger.
 */
export const KEY_WRITERS: readonly [KeyWriter, ...KeyWriter[]] = [{ triggerKey: triggerKeyV1, boundsKey: boundsKeyV1 }];

/** A task's keys as stored in its entry. `version` is missing when the entry has no usable `keyVersion`. */
export interface StoredKeys {
    readonly version?: number;
    readonly trigger: string;
    readonly bounds: string;
}

/** How stored keys compare with a task's trigger now. `newer`: a newer version wrote them, so they can't be compared. */
export type KeyMatch = 'same' | 'bounds' | 'trigger' | 'newer';

/** The task's keys in the current version, to store. */
export function currentKeys(trigger: TaskTrigger, writers = KEY_WRITERS): Required<StoredKeys> {
    const writer = writers.at(-1) ?? writers[0];
    return { version: writers.length, trigger: writer.triggerKey(trigger), bounds: writer.boundsKey(trigger) };
}

/** Compares stored keys with the trigger, using the version that wrote them. */
export function matchKeys(stored: StoredKeys, trigger: TaskTrigger, writers = KEY_WRITERS): KeyMatch {
    if (stored.version === undefined) return 'trigger';
    if (stored.version > writers.length) return 'newer';
    const writer = writers[stored.version - 1];
    if (writer === undefined || writer.triggerKey(trigger) !== stored.trigger) return 'trigger';
    return writer.boundsKey(trigger) === stored.bounds ? 'same' : 'bounds';
}
