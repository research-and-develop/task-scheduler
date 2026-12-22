import { describe, expect, it } from 'vitest';
import { normalizeTask } from '../../../src/task/normalize.ts';
import { currentKeys, KEY_WRITERS, matchKeys, type KeyWriter } from '../../../src/task/trigger-key/index.ts';
import type { TaskDefinition } from '../../../src/task/types.ts';

const trigger = (definition: Omit<TaskDefinition, 'name' | 'action'>) =>
    normalizeTask({ name: 'job', action: () => 1, ...definition } as TaskDefinition).trigger;
const triggerKey = (definition: Omit<TaskDefinition, 'name' | 'action'>) => currentKeys(trigger(definition)).trigger;
const boundsKey = (definition: Omit<TaskDefinition, 'name' | 'action'>) => currentKeys(trigger(definition)).bounds;

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i).join();
const [ALL_HOURS, ALL_DAYS, ALL_MONTHS, ALL_WEEKDAYS] = [range(0, 23), range(1, 31), range(1, 12), range(0, 6)];

/**
 * Stored on users' disks. Never change an expected value here: a key format that must change becomes a new
 * version in `trigger-key/index.ts`, with golden keys of its own, and these keep passing.
 */
describe('version 1 keys, exactly as stored', () => {
    it.each<[string, Omit<TaskDefinition, 'name' | 'action'>, string]>([
        ['once', { schedule: { at: 1_767_225_600_000 } }, 'once;at=1767225600000'],
        ['every', { schedule: { every: '5m' } }, 'every;ms=300000'],
        ['cron', { schedule: { hours: 9 } }, `cron;s=0;m=0;h=9;dom=${ALL_DAYS};mon=${ALL_MONTHS};dow=${ALL_WEEKDAYS}`],
        ['cron with lists', { schedule: { days: 'Mon-Fri', hours: [17, 9], minutes: '0,30' } }, `cron;s=0;m=0,30;h=9,17;dom=${ALL_DAYS};mon=${ALL_MONTHS};dow=1,2,3,4,5`],
        ['every hour of a month', { schedule: { months: 'Jan', hours: '*' } }, `cron;s=0;m=0;h=${ALL_HOURS};dom=${ALL_DAYS};mon=1;dow=${ALL_WEEKDAYS}`],
        ['the last day of the month', { schedule: { daysOfMonth: 'L' } }, `cron;s=0;m=0;h=0;dom=-1;mon=${ALL_MONTHS};dow=${ALL_WEEKDAYS}`],
        ['the second Tuesday', { schedule: { days: 'Tue', nth: 2, hours: 8 } }, `cron;s=0;m=0;h=8;dom=8,9,10,11,12,13,14;mon=${ALL_MONTHS};dow=2`],
        ['the last Friday', { schedule: { days: 'Fri', nth: 'last', hours: 17 } }, `cron;s=0;m=0;h=17;dom=-7,-6,-5,-4,-3,-2,-1;mon=${ALL_MONTHS};dow=5`],
        ['a window', { schedule: { between: '09:00-11:30', days: 'weekdays' } }, 'window;start=32400;end=41400;dow=1,2,3,4,5'],
        ['a window over midnight', { schedule: { between: '22:00-02:00', days: 'Fri' } }, 'window;start=79200;end=7200;dow=5'],
        ['after one', { after: 'load' }, 'after;parents=load;when=succeeded'],
        ['after a list of one', { after: ['load'] }, 'after;parents=load;when=succeeded;fanIn=1'],
        ['after several, in any order', { after: ['save', 'load'] }, 'after;parents=load,save;when=succeeded;fanIn=1'],
        ['after a failure', { after: 'load', when: 'failed' }, 'after;parents=load;when=failed'],
        ['after any outcome', { after: 'load', when: 'finished' }, 'after;parents=load;when=finished']
    ])('%s', (_case, definition, key) => {
        expect(triggerKey(definition)).toBe(key);
        expect(currentKeys(trigger(definition)).version).toBe(1);
    });

    it.each<[string, Omit<TaskDefinition, 'name' | 'action'>, string]>([
        ['none', { schedule: { every: '5m' } }, 'bounds'],
        ['a one-off', { schedule: { at: 0 } }, 'bounds'],
        ['times', { schedule: { every: '5m', times: 3 } }, 'bounds;times=3'],
        ['all three', { schedule: { hours: 9, from: 1_000, until: 2_000_000, times: 3 } }, 'bounds;from=1000;until=2000000;times=3'],
        ['a task with after', { after: 'load' }, '']
    ])('bounds: %s', (_case, definition, key) => {
        expect(boundsKey(definition)).toBe(key);
    });
});

describe('trigger keys', () => {
    it('are equal for the same trigger written differently, and leave out runOnStart and the bounds', () => {
        expect(triggerKey({ schedule: { every: '5m' } })).toBe(triggerKey({ schedule: { every: 300_000 } }));
        expect(triggerKey({ schedule: { cron: '0 9 * * *' } })).toBe(triggerKey({ schedule: { hours: 9 } }));
        expect(triggerKey({ schedule: { every: '5m', times: 3 }, runOnStart: true })).toBe(triggerKey({ schedule: { every: '5m' } }));
    });
});

describe('matchKeys', () => {
    const every = (extra = {}) => trigger({ schedule: { every: '5m', ...extra } });
    const next: KeyWriter = { triggerKey: () => 'new format', boundsKey: () => 'new bounds' };

    it('tells the same trigger, changed bounds and a changed trigger apart', () => {
        const stored = currentKeys(every());
        expect(matchKeys(stored, every())).toBe('same');
        expect(matchKeys(stored, every({ times: 2 }))).toBe('bounds');
        expect(matchKeys(stored, trigger({ schedule: { every: '6m' } }))).toBe('trigger');
    });

    it('compares an older entry with the version that wrote it, so a new key format changes no trigger', () => {
        const stored = currentKeys(every());
        const writers = [...KEY_WRITERS, next] as const;
        expect(currentKeys(every(), writers)).toEqual({ version: 2, trigger: 'new format', bounds: 'new bounds' });
        expect(matchKeys(stored, every(), writers)).toBe('same');
        expect(matchKeys(stored, every({ times: 2 }), writers)).toBe('bounds');
        expect(matchKeys(stored, trigger({ after: 'a' }), writers)).toBe('trigger');
    });

    it('cannot compare keys from a newer version, and takes a missing version for a changed trigger', () => {
        expect(matchKeys({ version: 2, trigger: 'x', bounds: '' }, every())).toBe('newer');
        const { trigger: key, bounds } = currentKeys(every());
        expect(matchKeys({ trigger: key, bounds }, every())).toBe('trigger');
    });
});
