import { describe, expect, it } from 'vitest';
import { TaskFailure } from '../../src/errors.ts';
import { fromReturn, fromThrow, toRunError } from '../../src/run/outcome.ts';

describe('run outcome', () => {
    it('a returned value is a success', () => {
        expect(fromReturn({ rows: 3 })).toEqual({ ok: true, value: { rows: 3 } });
        expect(fromReturn(undefined)).toEqual({ ok: true, value: undefined });
    });

    it('a returned Error is a failure, with its exitCode or 1', () => {
        const plain = new Error('nope');
        expect(fromReturn(plain)).toEqual({ ok: false, error: plain, exitCode: 1 });
        const coded = Object.assign(new Error('rate limited'), { exitCode: 10 });
        expect(fromReturn(coded)).toMatchObject({ ok: false, exitCode: 10 });
        expect(fromReturn(new TaskFailure('bad', { exitCode: 3 }))).toMatchObject({ ok: false, exitCode: 3 });
    });

    it('treats exitCode 0 or non-integers on a failure as 1', () => {
        expect(fromReturn(Object.assign(new Error(), { exitCode: 0 }))).toMatchObject({ exitCode: 1 });
        expect(fromReturn(Object.assign(new Error(), { exitCode: '2' }))).toMatchObject({ exitCode: 1 });
    });

    it('a throw is a failure; non-Error throws are wrapped', () => {
        const error = new Error('boom');
        expect(fromThrow(error)).toEqual({ ok: false, error, exitCode: 1 });
        const wrapped = fromThrow('just a string');
        expect(wrapped.ok).toBe(false);
        expect(!wrapped.ok && wrapped.error.message).toMatch(/non-Error value: just a string/);
    });

    it('describes errors in a JSON-safe way', () => {
        const error = Object.assign(new TypeError('bad input'), { code: 'E_BAD' });
        const described = toRunError(error);
        expect(described).toMatchObject({ name: 'TypeError', message: 'bad input', code: 'E_BAD' });
        expect(typeof described.stack).toBe('string');
        expect(JSON.parse(JSON.stringify(described))).toEqual(described);
    });

    describe('retryable: false', () => {
        it('TaskFailure takes it as an option and defaults to retryable', () => {
            expect(new TaskFailure('bad').retryable).toBe(true);
            expect(new TaskFailure('bad', { retryable: false }).retryable).toBe(false);
            expect(toRunError(new TaskFailure('bad input', { retryable: false }))).toMatchObject({ retryable: false });
            expect(toRunError(new TaskFailure('flaky'))).not.toHaveProperty('retryable');
        });

        it('any error whose retryable property is exactly false is copied, duck-typed like exitCode', () => {
            expect(toRunError(Object.assign(new Error('404'), { retryable: false }))).toMatchObject({ retryable: false });
            expect(toRunError(Object.assign(new Error('x'), { retryable: 0 }))).not.toHaveProperty('retryable');
            expect(toRunError(Object.assign(new Error('x'), { retryable: 'false' }))).not.toHaveProperty('retryable');
        });

        it('a retryable getter that throws does not break the run, and cause is not inspected', () => {
            const hostile = new Error('x');
            Object.defineProperty(hostile, 'retryable', {
                get() {
                    throw new Error('getter exploded');
                }
            });
            expect(toRunError(hostile)).not.toHaveProperty('retryable');
            const wrapped = new Error('outer', { cause: new TaskFailure('inner', { retryable: false }) });
            expect(toRunError(wrapped)).not.toHaveProperty('retryable');
        });
    });
});
