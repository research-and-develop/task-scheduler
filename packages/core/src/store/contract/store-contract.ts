/**
 * The behaviour every `Store` must have, as a plain function so any test runner can run it:
 * `storeContract({ describe, it }, () => new MyStore())`. It asserts with `node:assert/strict` and
 * imports nothing else, so it stays free of test-framework dependencies. Exported from `/testing`.
 */
import type { Store } from '../store.ts';
import { runsContract } from './runs.ts';
import { stateContract } from './state.ts';

/** The two functions of a test runner the contract uses. Vitest, Jest and `node:test` all fit. */
export interface ContractRunner {
    describe(name: string, body: () => void): void;
    it(name: string, body: () => Promise<void> | void): void;
}

/**
 * Registers the store contract's tests with `runner`. `createStore` makes a new, empty store for each
 * test. A state store (with `claim`, `renew`, `saveTasks` and `release`) also runs the lease and saving
 * rules. Assertions check error `.code`, never `instanceof`, so a store built against another copy of
 * core still passes.
 */
export function storeContract(runner: ContractRunner, createStore: () => Store | Promise<Store>): void {
    runsContract(runner, createStore);
    stateContract(runner, createStore);
}
