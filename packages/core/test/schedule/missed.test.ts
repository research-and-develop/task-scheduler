import { describe, expect, it } from 'vitest';
import { firstMissed } from '../../src/schedule/missed.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import type { ScheduleCursor, ScheduleInput } from '../../src/schedule/types.ts';
import { local, wall } from '../helpers/local.ts';

const env = { random: () => 0 };
const missed = (input: ScheduleInput, cursor: ScheduleCursor, now: number) => wall(firstMissed(parseSchedule(input), cursor, now, env));

describe('firstMissed', () => {
    it('finds the first occurrence after the cursor, up to and including now', () => {
        const after = local(2023, 11, 20, 10);
        expect(missed({ minutes: 0 }, { after }, local(2023, 11, 20, 13, 30))).toBe('2023-11-20 11:00:00');
        expect(missed({ minutes: 0 }, { after }, local(2023, 11, 20, 11))).toBe('2023-11-20 11:00:00');
        expect(missed({ minutes: 0 }, { after }, local(2023, 11, 20, 10, 59, 59))).toBeNull();
    });

    it('catches a one-off time that passed after the cursor, and nothing before it', () => {
        const at = local(2023, 11, 20, 12);
        expect(missed({ at }, { after: local(2023, 11, 20, 10) }, local(2023, 11, 20, 14))).toBe('2023-11-20 12:00:00');
        expect(missed({ at }, { after: local(2023, 11, 20, 13) }, local(2023, 11, 20, 14))).toBeNull();
        expect(missed({ at }, { after: local(2023, 11, 20, 10) }, local(2023, 11, 20, 11))).toBeNull();
    });

    it('counts a window only once it has fully passed, at its latest second', () => {
        const window = { between: '09:00-11:00' };
        const ranMonday = local(2023, 11, 20, 10, 15);
        const cursor = { after: ranMonday, last: ranMonday };
        expect(missed(window, cursor, local(2023, 11, 21, 12))).toBe('2023-11-21 11:00:00');
        expect(missed(window, cursor, local(2023, 11, 21, 10))).toBeNull();
        expect(missed({ ...window, until: local(2023, 11, 21, 10, 30) }, cursor, local(2023, 11, 21, 12))).toBe(
            '2023-11-21 10:30:00'
        );
    });

    it('applies from, until and times', () => {
        const after = local(2023, 11, 20, 10);
        const now = local(2023, 11, 20, 14, 30);
        expect(missed({ minutes: 0, from: local(2023, 11, 20, 15) }, { after }, now)).toBeNull();
        expect(missed({ minutes: 0, from: local(2023, 11, 20, 13) }, { after }, now)).toBe('2023-11-20 13:00:00');
        expect(missed({ minutes: 0, until: local(2023, 11, 20, 12) }, { after }, now)).toBe('2023-11-20 11:00:00');
        expect(missed({ minutes: 0, times: 2 }, { after, count: 2 }, now)).toBeNull();
        expect(missed({ minutes: 0, times: 2 }, { after, count: 1 }, now)).toBe('2023-11-20 11:00:00');
    });

    it('for an interval, is when the countdown ran out', () => {
        const after = local(2023, 11, 20, 10);
        expect(missed({ every: '1h' }, { after }, local(2023, 11, 20, 12))).toBe('2023-11-20 11:00:00');
        expect(missed({ every: '1h' }, { after }, local(2023, 11, 20, 10, 30))).toBeNull();
    });
});
