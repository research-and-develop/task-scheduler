import { describe, expect, it } from 'vitest';
import { ScheduleError } from '../../src/errors.ts';
import { parseMonths } from '../../src/schedule/months.ts';
import type { MonthsInput } from '../../src/schedule/types.ts';

const PATH = 'schedule.months';

describe('parseMonths', () => {
    it.each<[MonthsInput, number[]]>([
        [1, [1]],
        ['12', [12]],
        ['Jan', [1]],
        ['january', [1]],
        ['JAN-MAR', [1, 2, 3]],
        ['jan,jul', [1, 7]],
        ['*/3', [1, 4, 7, 10]],
        ['Mar-Dec/3', [3, 6, 9, 12]],
        [['March', 9, 'dec'], [3, 9, 12]]
    ])('reads %j', (input, expected) => {
        expect(parseMonths(input, PATH)).toEqual(expected);
    });

    it.each<[unknown, RegExp]>([
        ['Smarch', /unknown month "Smarch"/],
        ['Ju', /unknown month "Ju"/],
        [0, /0 is not a whole number from 1 to 12/],
        ['Dec-Jan', /runs backwards/],
        [[], /empty list/]
    ])('rejects %j', (input, message) => {
        expect(() => parseMonths(input as MonthsInput, PATH)).toThrow(ScheduleError);
        expect(() => parseMonths(input as MonthsInput, PATH)).toThrow(message);
    });
});
