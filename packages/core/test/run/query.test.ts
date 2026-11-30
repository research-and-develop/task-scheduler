import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { parseRunQuery } from '../../src/run/query.ts';

describe('parseRunQuery', () => {
    it('defaults to 100 newest runs', () => {
        expect(parseRunQuery(undefined)).toEqual({ limit: 100 });
        expect(parseRunQuery({})).toEqual({ limit: 100 });
    });

    it('turns task into a list of tasks and dates into epoch ms', () => {
        const since = new Date(Date.UTC(2026, 0, 1));
        const before = new Date(Date.UTC(2026, 0, 2));
        expect(parseRunQuery({ task: 'a', since, before, outcome: 'failure', trigger: 'manual', cursor: 'm:5', limit: 10 })).toEqual({
            tasks: ['a'],
            since: since.getTime(),
            before: before.getTime(),
            outcome: 'failure',
            trigger: 'manual',
            cursor: 'm:5',
            limit: 10
        });
        expect(parseRunQuery({ task: ['a', 'b'] })).toMatchObject({ tasks: ['a', 'b'] });
        expect(parseRunQuery({ task: [] })).toMatchObject({ tasks: [] });
    });

    it.each<[unknown, RegExp]>([
        ['a', /the query must be an object/],
        [{ tasks: ['a'] }, /unknown option "tasks"/],
        [{ task: 5 }, /"task" must be a task name or a list of names/],
        [{ task: ['a', 1] }, /"task" must be a task name/],
        [{ outcome: 'failed' }, /"outcome" must be one of success, failure, timeout, cancelled/],
        [{ trigger: 'cron' }, /"trigger" must be one of/],
        [{ since: '2026-01-01' }, /"since" must be a valid Date/],
        [{ before: new Date(NaN) }, /"before" must be a valid Date/],
        [{ since: new Date(2), before: new Date(1) }, /"since" must be before "before"/],
        [{ since: new Date(1), before: new Date(1) }, /"since" must be before "before"/],
        [{ cursor: '' }, /"cursor" must be the "next" of a previous page/],
        [{ cursor: 'x'.repeat(513) }, /"cursor"/],
        [{ limit: 0 }, /"limit" must be a whole number from 1 to 1000, got 0/],
        [{ limit: 1001 }, /got 1001/],
        [{ limit: 2.5 }, /got 2.5/]
    ])('rejects %j with INVALID_ARGUMENT', (query, message) => {
        expect(() => parseRunQuery(query)).toThrow(message);
        expect(() => parseRunQuery(query)).toThrow(expect.objectContaining({ code: ErrorCode.INVALID_ARGUMENT }));
    });
});
