import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../src/errors.ts';
import { childrenOf, findCycle, validateGraph } from '../../src/task/graph.ts';
import { normalizeTask } from '../../src/task/normalize.ts';
import type { NormalizedTask } from '../../src/task/types.ts';

const action = () => undefined;
const scheduled = (name: string) => normalizeTask({ name, action, schedule: { every: 1000 } });
const dependent = (name: string, after: string | string[]) => normalizeTask({ name, action, after });
const graph = (...tasks: NormalizedTask[]) => new Map(tasks.map(task => [task.name, task]));

describe('task graph', () => {
    it('lists direct children in insertion order', () => {
        const tasks = [scheduled('a'), dependent('b', 'a'), dependent('c', 'b'), dependent('d', 'a')];
        expect(childrenOf(tasks, 'a').map(t => t.name)).toEqual(['b', 'd']);
        expect(childrenOf(tasks, 'c')).toEqual([]);
    });

    it('finds no cycle in a valid chain', () => {
        expect(findCycle(graph(scheduled('a'), dependent('b', 'a'), dependent('c', 'b')))).toBeNull();
    });

    it('reports the path of a cycle', () => {
        const cycle = findCycle(graph(scheduled('x'), dependent('a', 'c'), dependent('b', 'a'), dependent('c', 'b')));
        expect(cycle).toHaveLength(4);
        expect(cycle![0]).toBe(cycle![3]);
        expect(new Set(cycle)).toEqual(new Set(['a', 'b', 'c']));
    });

    it('rejects unknown parents and cycles with specific codes', () => {
        expect(() => validateGraph(graph(dependent('b', 'missing')))).toThrow(
            expect.objectContaining({ code: ErrorCode.UNKNOWN_PARENT, task: 'b' })
        );
        expect(() => validateGraph(graph(dependent('a', 'b'), dependent('b', 'a')))).toThrow(
            expect.objectContaining({ code: ErrorCode.DEPENDENCY_CYCLE })
        );
        expect(() => validateGraph(graph(dependent('a', 'b'), dependent('b', 'a')))).toThrow(/a → b → a|b → a → b/);
    });

    it('checks only the given tasks for unknown parents', () => {
        const tasks = graph(scheduled('a'), dependent('orphan', 'missing'), dependent('b', 'a'));
        expect(() => validateGraph(tasks, [tasks.get('b')!])).not.toThrow();
    });

    describe('with several parents (fan-in)', () => {
        it('lists a task as a child of each of its parents', () => {
            const tasks = [scheduled('a'), scheduled('b'), dependent('c', ['a', 'b'])];
            expect(childrenOf(tasks, 'a').map(t => t.name)).toEqual(['c']);
            expect(childrenOf(tasks, 'b').map(t => t.name)).toEqual(['c']);
        });

        it('accepts a diamond: two paths to the same ancestor are not a cycle', () => {
            expect(findCycle(graph(scheduled('a'), dependent('b', 'a'), dependent('c', 'a'), dependent('d', ['b', 'c'])))).toBeNull();
        });

        it('finds a cycle through the second parent', () => {
            expect(findCycle(graph(scheduled('a'), dependent('b', ['a', 'c']), dependent('c', 'b')))).toEqual(['b', 'c', 'b']);
        });

        it('names the missing parent', () => {
            expect(() => validateGraph(graph(scheduled('a'), dependent('c', ['a', 'nope'])))).toThrow(/runs after "nope"/);
        });
    });
});
