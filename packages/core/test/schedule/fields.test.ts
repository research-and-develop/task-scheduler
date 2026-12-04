import { describe, expect, it } from 'vitest';
import { ErrorCode, ScheduleError } from '../../src/errors.ts';
import { ALL_DAYS, parseDays, parseField } from '../../src/schedule/fields.ts';

const HOURS = { min: 0, max: 23, path: 'schedule.hours' };
const MINUTES = { min: 0, max: 59, path: 'schedule.minutes' };

describe('parseField', () => {
    it.each([
        ['*', HOURS, Array.from({ length: 24 }, (_, i) => i)],
        [9, HOURS, [9]],
        ['9', HOURS, [9]],
        ['15,9,9', HOURS, [9, 15]],
        ['9-12', HOURS, [9, 10, 11, 12]],
        ['*/15', MINUTES, [0, 15, 30, 45]],
        ['10-20/5', MINUTES, [10, 15, 20]],
        ['50/5', MINUTES, [50, 55]],
        [' 1 , 2 ', HOURS, [1, 2]],
        [[3, 1, 2, 1], HOURS, [1, 2, 3]],
        ['0,30', MINUTES, [0, 30]]
    ])('reads %j', (input, range, expected) => {
        expect(parseField(input, range)).toEqual(expected);
    });

    it.each([
        ['x'], ['9h'], ['24'], ['-1'], ['12-9'], ['*/0'], ['1/2/3'], [''], ['1,,2'], [[]], [[1.5]], [75], [NaN], ['1-2-3']
    ])('rejects %j with a ScheduleError naming the field', input => {
        try {
            parseField(input as never, HOURS);
            expect.unreachable();
        } catch (error) {
            expect(error).toBeInstanceOf(ScheduleError);
            expect(error).toMatchObject({ code: ErrorCode.INVALID_SCHEDULE, path: 'schedule.hours' });
        }
    });

    it.each([[''], ['  ']])('says what to do instead when given an empty string (%j), such as an unset env variable', input => {
        expect(() => parseField(input, HOURS)).toThrow(/schedule\.hours: is an empty string; leave the field out for its default, or use "\*"/);
        expect(() => parseDays(input, 'schedule.days')).toThrow(/schedule\.days: is an empty string; leave the field out/);
    });

    it('returns frozen arrays', () => {
        expect(Object.isFrozen(parseField('1,2', HOURS))).toBe(true);
    });
});

describe('parseDays', () => {
    it.each([
        [undefined, ALL_DAYS],
        ['*', ALL_DAYS],
        ['everyday', ALL_DAYS],
        ['weekdays', [1, 2, 3, 4, 5]],
        ['Weekends', [0, 6]],
        ['Monday', [1]],
        ['Mon,Wed', [1, 3]],
        ['mo, we, fr', [1, 3, 5]],
        ['SUNDAY', [0]],
        ['Mon-Fri', [1, 2, 3, 4, 5]],
        ['Fri-Mon', [0, 1, 5, 6]],
        ['0,7', [0]],
        ['1-3', [1, 2, 3]],
        [['Tuesday', 'Thursday'], [2, 4]],
        [['Sun', 6, 7], [0, 6]]
    ])('reads %j', (input, expected) => {
        expect(parseDays(input, 'schedule.days')).toEqual(expected);
    });

    it.each([['M'], ['T'], ['Funday'], ['8'], [''], ['Mon-Wed-Fri'], [[]], [[9]], [[{}]], [42]])(
        'rejects %j (single letters are ambiguous and no longer accepted)',
        input => {
            expect(() => parseDays(input as never, 'schedule.days')).toThrow(ScheduleError);
        }
    );
});
