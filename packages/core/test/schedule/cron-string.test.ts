import { describe, expect, it } from 'vitest';
import { ErrorCode, ScheduleError } from '../../src/errors.ts';
import { ALL_DAYS } from '../../src/schedule/fields.ts';
import { nextRunAt } from '../../src/schedule/next-run.ts';
import { parseSchedule } from '../../src/schedule/parse.ts';
import { local, wall } from '../helpers/local.ts';

const all = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const cron = (text: string) => parseSchedule({ cron: text });

describe('cron strings', () => {
    it('reads 5 fields with seconds at 0', () => {
        expect(cron('30 9 * * Mon-Fri')).toEqual({
            kind: 'cron',
            seconds: [0],
            minutes: [30],
            hours: [9],
            daysOfMonth: all(1, 31),
            months: all(1, 12),
            daysOfWeek: [1, 2, 3, 4, 5]
        });
    });

    it('reads 6 fields with seconds first', () => {
        expect(cron('*/10 0 12 * * *')).toMatchObject({ seconds: [0, 10, 20, 30, 40, 50], minutes: [0], hours: [12] });
    });

    it('reads names, 7 as Sunday, ? as *, and steps in day-of-week', () => {
        expect(cron('0 0 1 jan-mar ?')).toMatchObject({ daysOfMonth: [1], months: [1, 2, 3], daysOfWeek: ALL_DAYS });
        expect(cron('0 0 * * 7')).toMatchObject({ daysOfWeek: [0] });
        expect(cron('0 0 * * 5-7')).toMatchObject({ daysOfWeek: [0, 5, 6] });
        expect(cron('0 0 * * */2')).toMatchObject({ daysOfWeek: [0, 2, 4, 6] });
        expect(cron('0 0 * * SUN,sat')).toMatchObject({ daysOfWeek: [0, 6] });
    });

    it.each([
        ['@hourly', '2023-11-20 11:00:00'],
        ['@daily', '2023-11-21 00:00:00'],
        ['@weekly', '2023-11-26 00:00:00'],
        ['@monthly', '2023-12-01 00:00:00'],
        ['@yearly', '2024-01-01 00:00:00'],
        ['@ANNUALLY', '2024-01-01 00:00:00']
    ])('expands %s', (macro, expected) => {
        const after = local(2023, 11, 20, 10, 30);
        expect(wall(nextRunAt(cron(macro), { after }, { random: () => 0 }))).toBe(expected);
    });

    it.each<[unknown, RegExp]>([
        ['0 9 * *', /has 4 fields; expected 5/],
        ['0 0 9 * * * *', /has 7 fields/],
        ['@sometimes', /unknown macro "@sometimes"/],
        ['0 0 1 * Mon', /restricts both day-of-month \(1\) and day-of-week \(Mon\)/],
        ['0 25 * * *', /schedule\.cron\.hours/],
        ['0 0 * Smarch *', /unknown month/],
        ['0 0 * * Funday', /schedule\.cron\.days/],
        ['0 0 31 2 *', /never occurs/],
        [42, /expected a cron expression/]
    ])('rejects %j', (text, message) => {
        expect(() => parseSchedule({ cron: text as string })).toThrow(ScheduleError);
        expect(() => parseSchedule({ cron: text as string })).toThrow(message);
    });

    it('points errors at the cron field', () => {
        try {
            cron('0 9 * *');
            expect.unreachable();
        } catch (error) {
            expect(error).toMatchObject({ code: ErrorCode.INVALID_SCHEDULE, path: 'schedule.cron' });
        }
    });
});
