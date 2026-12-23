---
type: plan
title: Phase 4, executors
status: draft
created: 2026-12-23
updated: 2026-12-23
scope: packages/core, packages/store-sqlite
related: [plan_20261204_phase-3-persistence.md, plan_20261221_persistence-hardening.md, ../../core/retries-and-overlap.md, ../../core/persistence.md]
---

# Phase 4: executors

A task can run a program, a shell line, or a JavaScript or TypeScript file, outside the scheduler's own thread. Such a
task can use a whole CPU core without holding up the others, and it can really be stopped.

## Why

Every action runs in the scheduler's process (`execute/in-process.ts`). Two things follow:
- **CPU-heavy work blocks everything:** timers fire late, and with a state store the lease isn't renewed.
- **A timeout can't stop anything.** It aborts `ctx.signal` and ends the run (`run/run-task.ts`), but an action that
  ignores the signal keeps running. The next run then starts next to it, whatever `overlap` says.

Running a program is possible today with `child_process` inside an action, but each user has to get killing, output
and Windows right alone. The experiments below show how much there is to get wrong.

Three independent reviews attacked the first draft; what they changed is under [Review notes](#review-notes).

## Decisions confirmed (2026-12-23)

1. **`action` takes an object as well as a function:** `{ command: [...] }`, `{ shell: '...' }` or `{ module: ... }`. One
   field still says what a task does, `update()` keeps working as it does, and a definition can come from a JSON file,
   which the CLI phase needs.
2. **A module runs in a worker thread by default, or in a process of its own** with `isolation: 'process'`. Both use the
   same module format.
3. **It lives in core,** released as 0.3.0. It needs only Node built-ins, and the web and CLI phases can rely on it.
4. **A run whose program is being stopped ends when the program is gone,** not at the moment of the timeout. A retry or
   the next run never overlaps with the old program.

## Words used below

- **Program:** what a `command` or `shell` action starts, with everything it starts itself.
- **Module:** the file a `module` action names. **Host:** our small file that runs in the new thread or process, loads the
  module and calls it.
- **Stopping** a run: its timeout, `cancel(runId)`, or the end of `stop()`'s grace period.
- **Fencing:** the scheduler lost its store's lease and must stop at once.

## What the experiments showed

Run on 2026-12-23 with Node 24.18, on Windows 11 and in `node:24-alpine`:

| Question | Windows | Linux |
|---|---|---|
| `child.kill()` on a shell: does the program it started go on? | yes | yes |
| Killing the whole tree | `taskkill /T /F`: works, 0.7 to 3.3 s | `kill(-pid)` on an own group: works, 2 ms |
| Can a program clean up on `SIGTERM`? | no, it is killed at once | yes |
| The scheduler's process is killed: does its program go on? | no (yes in an own group, or behind a shell) | yes |
| …and a forked module that exits on `disconnect`? | no | no |
| …and a program with a watcher (see D)? | – | no: it cleans up and ends; a busy loop and one that ignores `SIGTERM` too |
| A program that goes on printing while it cleans up, after the scheduler was killed | – | fails, unless the watcher holds its output pipes too |
| `close` event when a leftover process holds the output | comes with `exit` | doesn't come while that process lives |
| Missing working directory | `ENOENT` naming the *program* | same |
| `npm` without a shell | `ENOENT`; `npm.cmd` gives `EINVAL` | works |
| Thread terminated right after its result: printed lines received | 1 of 2,000 | 1 of 2,000 |
| Thread that ends by itself | all 2,000 | all 2,000 |
| `terminate()` of a busy loop | 6 ms | 1 ms |
| `terminate()` during `execFileSync` | waits for the program | same |
| An error copied to the scheduler keeps | message and stack; loses `code`, `retryable`, its class name | same |
| `SIGTERM` to a shell's group: does the shell wait for its program? | – | no, it is gone after 1 ms |
| Is a killed group seen as gone? | – | yes with an init process; not when Node is the container's process 1 (dead entries stay) |
| `taskkill /T` once the first process has exited | can't find the rest | – |
| `process.send()` of 30 MB, then `disconnect()` | nothing arrives, unless done in `send`'s callback | same |
| `spawn` with no file handles left | – | no `pid`, no pipes; `error`, never `exit` |

Also: the host file works as a thread and as a process, from source (`.ts`) and from the build (`.js`). The types in A
were compiled with `tsc`.

## A. The API

```ts
scheduler
    .add({ name: 'backup', schedule: { hours: 3 }, timeout: '1h', action: { command: ['pg_dump', '-f', 'db.sql', 'mydb'] } })
    .add({ name: 'pack', after: 'backup', action: { shell: 'gzip -c db.sql > db.sql.gz' } })
    .add({
        name: 'resize',
        schedule: { every: '5m' },
        args: { width: 800 },
        action: { module: new URL('./resize.ts', import.meta.url) }
    });
```

Exactly one of `command`, `shell` and `module` says what kind it is. Every wrong value is `INVALID_TASK` at `add()` and
`update()`, naming the key:

| Key | On | Meaning and default | Rejected |
|---|---|---|---|
| `command` | – | The program and its arguments. No shell: each argument arrives exactly as written. | Not a list of strings, empty, an empty first item, a NUL character |
| `shell` | – | One line for `/bin/sh`, or `cmd.exe` on Windows, where `npm` and other `.cmd` files need it. | Not a string, blank, NUL |
| `module` | – | A file: a path or a `file:` URL. A relative path counts from the working directory at `add()`, as for `FileStore`. | Another kind of URL, blank, a file that doesn't exist |
| `cwd` | command, shell | Working directory. Default: the scheduler's. | Not a string, blank, NUL |
| `env` | command, shell | Variables added to the scheduler's own; `null` removes one. | A value that isn't a string or `null`, NUL |
| `stdin` | command, shell | `'json'`: the program gets `{"args":…,"input":…}`. Default: nothing. | Anything else |
| `result` | command, shell | `'text'` or `'json'`: standard output is the run's result. Default: it is logged; no result. | Anything else |
| `isolation` | module | `'thread'` (default) or `'process'`. | Anything else |
| `killAfter` | all | Time to stop by itself before it is killed. Default `'5s'`. | Not a duration, over `'1m'` |

- **Unknown keys, and keys of another kind,** are rejected too. A patch replaces `action` whole, as it does `args`.
- **`action` is read once, when it is given:** at `add()`, or in an `update()` that contains it. That is also when the module
  file is looked for. The task keeps the result, and an `update()` of something else reuses it instead of reading the raw
  definition again (`update.ts`, `patch.ts`), where a relative path could now mean another file.
- **Why the file is looked for:** otherwise a typo in a monthly task shows up a month later. Programs aren't checked: they
  may come from `PATH`.
- **Types.** New: `CommandAction`, `ShellAction`, `ModuleAction<Result>`, and `TaskAction`, the union with a function.
  - `action` is a method today, which lets a task with narrower `args` or `input` pass to `add()`. In a union the function
    needs the type `{ fn(ctx: ActionContext<Args>): Result | Promise<Result> }['fn']` to keep that. Compiled against the
    repo's types and tests.
  - `command` is `readonly string[]`, not "at least one": a list from JSON or `argv.map()` wouldn't fit otherwise.
  - `defineTask` infers a function's result as before. For a module, write `{ module } as ModuleAction<Thumbnail>`.
    Without that, and for programs, the result is `unknown`.
- **Breaking for types only:** code that calls `definition.action(ctx)` itself must check that it is a function.

## B. Programs

1. **Starting.** `spawn`, without a shell for `command`, always with `windowsHide`. On Linux and macOS in a group of its own,
   so that all of it can be killed, and Ctrl+C in a terminal doesn't kill it before `stop()` has waited for it. (On Windows,
   `windowsHide` has that effect.)
2. **What it can read:** `TASK_SCHEDULER_TASK`, `_RUN_ID`, `_TRIGGER`, `_ATTEMPT` and `_SCHEDULED_FOR` in its environment, and
   `ctx.args` and `ctx.input` with `stdin: 'json'`. We never put values into a command line, so an input can't inject
   anything. A program that doesn't read its standard input is fine (`EPIPE` and `EOF` are ignored). Values JSON can't
   hold fail the run. On Windows, `env` names are matched whatever their case, as the system does.
3. **Output.** Each line becomes a log entry of the run (`info`, `meta: { stream: 'stdout' | 'stderr' }`), so it reaches the
   logger and `run:log`. Standard error isn't an error by itself: many programs write progress there.
   - UTF-8, split only at line ends, colour codes removed, a line cut at 8,192 characters. (`cmd.exe`'s own commands write
     another encoding; documented.)
   - The pipe is always read, so a slow logger never blocks a program. With 1,000 lines waiting for the logger, further
     lines are dropped and counted, and one `warn` says how many.
   - With `result`, standard output is collected and not logged. Over 10 MB, or invalid JSON, fails the run rather than
     giving a part. `'text'` drops one line end at the end.
4. **Ending by itself.** The run ends at `exit`, after at most 1 s for output still in the pipes; then we close them. Waiting
   for `close` would hang on a leftover background process, and an open pipe would keep the scheduler's process alive.
   - Code 0 is success. Anything else is a failure with `COMMAND_FAILED`, and `run.exitCode` is the program's code, or 128
     plus the signal's number when something else killed it.
   - **The exit code decides at once.** The executor calls `request.decided()`: the timeout is off, and `cancel()` returns
     false from then on. So finished work isn't run again because of its last second of output.
   - **While a run is being stopped, the pipes stay open** until the group is gone or given up: a program that is still cleaning
     up would fail on its next line of output. After `force` they close at `exit`.
   - A background process the program leaves behind on purpose is left alone. It can overlap with the next run.
5. **It didn't start:** `START_FAILED`, with what to do. The working directory is checked first, since Node blames the
   program for it. On Windows, `ENOENT` and `EINVAL` suggest `shell`. `error` is listened to before anything else, and
   `pid` and the pipes may be missing.
6. **Secrets.** Messages name the program, never its arguments: `pg_dump exited with code 1: <last line of standard error>`.
   The last 20 lines take the place of `error.stack`. Node's own errors contain the arguments (`spawnargs`), so they are
   neither copied nor kept as `cause`. Documented: what a program prints ends up in the log and, when it fails, in the
   history; arguments show in the system's process list, so pass secrets in `env`.

## C. Modules

```ts
// resize.ts
import type { ActionContext } from '@research-and-develop/task-scheduler';
export default async (ctx: ActionContext<{ width: number }>) => { /* … */ };
```

1. **The contract of a function action:** return a value, throw or return an `Error`, use `ctx.signal` and `ctx.log()`. The
   default export is called. One compiled to CommonJS by TypeScript works too (its function sits in `default.default`).
2. **A new thread or process for each run.** Nothing leaks from one run to the next, and killing is always safe. Starting one
   took about 55 to 80 ms.
3. **Values are copied** (structured clone, in both kinds): `Date`, `Map` and typed arrays survive; a class instance arrives
   as a plain object, a `Buffer` in a thread as a `Uint8Array`. A function or a socket in `args`, `input` or the result
   fails the run, naming which of the three, with `retryable: false`.
4. **`ctx.chain` comes without the `result` of each run.** It holds what every ancestor returned: copying all of it each
   time is expensive, and one function in there would fail the run. The parent's result is `ctx.input`, as always.
5. **Errors are sent as plain fields** both ways, because copying loses most of them: `name`, `message`, `stack`, `code`,
   `exitCode`, `retryable`. That includes `ctx.signal.reason`.
6. **Messages.** A thread gets a private `MessageChannel`, so a module that uses `parentPort` itself can't confuse us. A process
   has one channel for both; messages that aren't ours are ignored. The first result wins: an error thrown later is logged.
7. **Printed output** (`console.log`) is logged by line, as for programs.
8. **After its result,** the host gets 1 s to end by itself, so its last lines arrive. A process disconnects only once the
   result was sent. A module that left a timer running is then ended, with a `debug` entry. As in B4, the result decides
   at once. This second is only for runs that aren't being stopped; those have until `killAfter`.
9. **It ended without a result** (`process.exit()`, out of memory, a crash in native code): a failure with its exit code, or
   1 if that was 0. `START_FAILED` if the module couldn't be loaded, or doesn't export a function.
10. **When to use a process:** native code that may crash Node, a module that needs `process.chdir()`, or one that starts
    programs. Ending a thread leaves those running; ending a process takes them along (see D for Windows).
11. **Node's own flags.** Both kinds get the scheduler's, with these exceptions:
    - If it was started with `-e`, `-p` or `--input-type`, a new process gets none, or it would run that code again. A thread
      gets none with `--input-type`, which Node refuses for files. Otherwise we don't set `execArgv` for a thread at all,
      because Node rejects some flags when they are given explicitly.
    - A process never gets `--inspect`, also not through `NODE_OPTIONS`: two processes can't share its port.

**Limits to document:** TypeScript files work directly, but not from `node_modules` (Node refuses). A bundled application
must keep the package external, or the host file isn't found; the error says so.

## D. Stopping work

| Step | Program, Linux and macOS | Program, Windows | Module |
|---|---|---|---|
| 1. Ask | `SIGTERM` to the group | not possible | `ctx.signal` aborts in the module |
| 2. Kill | `SIGKILL` to the group, after `killAfter` | `taskkill /T /F`, at once | terminate the thread, or kill the process's group or tree, after `killAfter` |
| 3. 5 s later, still there | Give up: the run ends, `scheduler:error` says what may still run | same | same |

- **Linux and macOS: the group decides, not its first process.** A shell exits on `SIGTERM` at once, while its program is still
  cleaning up. So we look when the first process exits, then every 50 ms, whether the group is gone, and use `SIGKILL`
  only when `killAfter` is over.
- **Gone** means: the first process has exited, and the group is empty or was sent `SIGKILL`. With Node as a container's
  process 1, dead processes stay listed, so stopping a program with children there can take the whole `killAfter`.
  `init: true` avoids that.
- **Windows: a module in its own process** says when it has settled after step 1, then waits; we kill it at that moment, or
  after `killAfter`. `taskkill` finds the programs it started only while it lives.
- **The outcome is what stopped it** (`timeout`, `cancelled`), whatever the exit code. `finishedAt` and `durationMs` include the
  stopping.
- **`cancel()` during a timeout's stopping wins:** the run ends as `cancelled` and isn't retried, which is what `cancel()`
  promises. A second `cancel()` changes nothing. Only `cancel(runId)` does this: the end of the grace period and fencing leave
  a run that timed out a `timeout`.
- **The slot, `overlap`, dependents and the retry delay** all wait for that end. So a run can last
  `timeout + killAfter + 5 s`. After a give-up, the next run can overlap: the one exception to decision 4, and reported.
- **`stop()` still always ends:** `gracePeriod`, plus the longest `killAfter` of the runs still going, plus 5 s, plus up to
  15 s for a store that hangs. That is 55 s by default. The Docker example's `stop_grace_period` goes from 45 to 60 s. The
  lease is renewed meanwhile.
- **Fencing and `simulateCrash` skip step 1.** The lease is given up at most 25 s after its last renewal and is free after
  30, so there is no time to ask: another scheduler starts the same task next. They raise **`force`**, a signal of its own for
  every live run, because a run that is already stopping ignores a second abort.
- **A run cancelled before its program started** starts nothing.
- **Function actions are unchanged:** their run still ends at the timeout.
- **Timers** (`killAfter`, the 5 s, the 1 s for output) come from the injected clock, with `elapsed`, and keep Node alive.
  With a fake clock, programs are real but time isn't: a normal run just works, a stop needs `advance()`, which may give
  up before the program had a real chance. The testing docs say to swap such an action for a function with `update()`.
- **After giving up,** the thread or process and its pipes are `unref`'d, so they don't keep the scheduler's process alive.

**If the scheduler's process dies:**

| How | Programs | Modules in a process |
|---|---|---|
| `process.exit()`, an uncaught error | Killed by an `exit` listener | same |
| `SIGKILL`, out of memory; `SIGTERM`, `SIGINT` (Ctrl+C) or `SIGHUP` without a handler | Linux and macOS: stopped by their watcher. Windows: killed by the system, but what they started goes on, so a `shell` action's program does too | Notice the lost connection, and kill themselves with their group. A busy loop can't notice: on Linux and macOS the watcher ends it, on Windows it goes on until the loop ends. |

- **The `exit` listener** can only do synchronous work: `process.kill`, or one `spawnSync` of `taskkill` for all of them, at
  most 5 s. There is one per scheduler, only while something runs.
- **The watcher** (Linux and macOS) is a small `/bin/sh` script, one for each program or module process, in a group of its own.
  It waits on a pipe that only the scheduler holds. The system closes that pipe however the scheduler ends, and the
  watcher then sends `SIGTERM` to the program's group, and `SIGKILL` after `killAfter`, at most 10 s.
  - **Why at most 10 s:** a store's lease is normally free 20 to 30 s after a crash, so the old program is gone before the
    next scheduler starts. (Without a state store, a quick restart can still overlap for those seconds.)
  - It starts right after the program, in the same tick, and reads the group's id from the pipe. When the program ends,
    or was given up, it gets `end` and leaves. It is `unref`'d, and ignores `SIGHUP`, `SIGINT` and `SIGTERM`.
  - It also gets the program's output pipes (`stdio`), only to hold them open: a program that prints while it cleans up would
    fail otherwise. Node stops reading a pipe that it hands on, so we call `resume()` afterwards. That output is lost.
  - It gets `PATH` and nothing else from the environment, and `/` as its working directory.
  - No `/bin/sh` (some minimal images), or it can't start: the program runs without it, with one `warn` for each scheduler.
  - Cost: about 4 ms and under 1 MB of memory for each run.
  - **What still gets away:** a program whose scheduler is killed in the few milliseconds while it starts, one that moves to a group of its
    own (a daemon), and one that runs as another user.
- **Ctrl+C is new:** today it also kills a program started inside an action, at once. Without a handler, the watcher
  now stops it. The docs still say to handle both signals with
  `stop()`, as the README snippet does.
- With `catchUp: 'once'`, the next start may run a task beside a program that got away. In a container, nothing outlives the
  main process. We document this and don't store process ids: after a restart, an id may belong to something else.

## Errors, events, exports

- **`ErrorCode.COMMAND_FAILED`:** a program exited with a code other than 0, or was killed by something else.
- **`ErrorCode.START_FAILED`:** a program or module couldn't be started or loaded. Retried like any failure: there may be too
  many processes just now.
- **Exports:** the types `CommandAction`, `ShellAction`, `ModuleAction` and `TaskAction`. No new events, and no change to the run
  record or the stored formats.

## Module layout

| File | Layer | Job |
|---|---|---|
| `core/src/task/action-types.ts` | task | The public action types |
| `core/src/task/parse-action.ts` | task | Turns `action` into one frozen, normalized form; no file access, and the working directory is passed in |
| `core/src/execute/executor.ts` | execute | The interface: `execute(request)`, `waitsForEnd`; the request gets `clock`, `force`, `decided()` and `report` (to the log or `scheduler:error`) |
| `core/src/execute/pick-executor.ts` | execute | The executor for a kind of action |
| `core/src/execute/check-module.ts` | execute | "This module file exists", for `add()` and `update()` |
| `core/src/execute/command.ts` | execute | Programs: start, read, end |
| `core/src/execute/command-error.ts` | execute | Messages and exit codes of programs |
| `core/src/execute/output-lines.ts` | execute | Bytes to log lines: decoding, limits, the last 20 lines |
| `core/src/execute/output-result.ts` | execute | Standard output as a result |
| `core/src/execute/module.ts` | execute | Modules: talks to the host, the same for both kinds |
| `core/src/execute/module-host.ts` | execute | The host file itself |
| `core/src/execute/module-messages.ts` | execute | Messages between the two, and errors as plain fields |
| `core/src/execute/stop-work.ts` | execute | The steps in D, over "ask" and "kill" functions; timers from the clock |
| `core/src/execute/kill-tree.ts` | execute | Group or `taskkill`, and whether a group is gone |
| `core/src/execute/child-env.ts` | execute | The environment and Node flags of a new process |
| `core/src/execute/watch-program.ts` | execute | The watcher: its script, starting and ending it |
| `core/src/execute/live-work.ts` | execute | What is running now, for the `exit` listener |

**An executor with `waitsForEnd` promises to settle** within `killAfter` + 5 s of the abort, and at most 5 s after `force`.
`stop-work.ts` is the one place that keeps the promise; `runTask` has no limit of its own.

Changed: `run/run-task.ts` (waits for the end), `task/normalize.ts`, `task/types.ts`, `task/define.ts`, `task/patch.ts`,
`scheduler/dispatcher.ts` (221 of 250 lines: the signals of live runs move to `scheduler/live-runs.ts`),
`scheduler/create-scheduler.ts`, `scheduler/api.ts`, `scheduler/update.ts`, `errors.ts`, `index.ts`.

## Docs, examples, release

- **New `docs/core/executors.md`,** grown with each kind: choosing between them, options, output, stopping, what survives a
  crash, Windows, Docker, secrets, and never building a `shell` line from outside input.
- **Changed with the code that changes them:** core README and CHANGELOG, `retries-and-overlap.md`, `persistence.md` (the formula for
  `stop()`, programs after a crash), `runtime-control.md` (`cancel`, `stop`), `dependencies.md` (what `ctx.input` is), `docs/README.md`,
  code map, testing guide, the audit checklist in `.agents/skills/wiki-audit/`; and the comments that say an action keeps
  running after its run (`task/types.ts`, `run-task.ts`, `in-process.ts`, `api.ts`, `patch.ts`).
- **Example `core-executors`:** one of each kind, a chain passing a result, a timeout that kills. Only `node` as the program,
  so it runs everywhere.
- **Core 0.3.0:** minor, because of the types.
- **store-sqlite 0.1.1:** nothing changes but the peer range, `^0.2.0 || ^0.3.0`, and the "follows core's minor" note.
- **One commit** has both versions, the peer range, `package-lock.json` and both dated CHANGELOG headings; otherwise
  `npm install` or the release notes guard fails. `releasing.md` says that 0.3.0 changes the `Store` interface; it doesn't.
- store-sqlite is released after core, through the workflow. Its trusted publisher is set up right before.

## Milestones

- **M1, waiting for the end:** steps 1–3. Internal only; the riskiest change to existing behaviour.
- **M2, programs:** steps 4–8.
- **M3, threads:** steps 9–11.
- **M4, processes:** steps 12–13.
- **M5, release:** steps 14–16.

Each kind is built and tested behind the executor interface first, and only then accepted by `add()`, in one step with its
types, errors, exports and docs (rule 8).

## Checklist

- [ ] 1. Executor interface with `waitsForEnd`, `force`, `decided()` and `report`; `live-runs.ts`; `runTask` waits. Fake
      executor: timeout, cancel, cancel during a timeout's stopping, timeout and cancel after `decided()`, retry, `overlap`, slot, dependents.
- [ ] 2. `stop-work.ts` with the fake clock: ask, kill, give up, forced at once and while stopping, already gone, a clock step.
- [ ] 3. Fencing and `simulateCrash` use `force`, also during `stop()`; `stop()` stays bounded; lease renewed while stopping.
- [ ] 4. `kill-tree.ts` and `child-env.ts`, with real processes: a shell's program that cleans up, one that ignores `SIGTERM`, a
      first process that is gone; Windows names.
- [ ] 5. `output-lines.ts` and `output-result.ts`: split UTF-8, long lines, colour codes, no final line end, a slow logger, a
      flood, over the limit, bad JSON.
- [ ] 6. `command.ts` and `command-error.ts`, with the action types and error codes they need, not exported yet: success, failure, signals, not started (also without `pid`), missing `cwd`, a leftover
      background process, output during cleanup, `stdin`, environment, no argument in any message.
- [ ] 7. `live-work.ts` and `watch-program.ts`, with real processes: a scheduler that exits; one killed with `SIGKILL`, and by `SIGINT` without a
      handler, with a program that prints while cleaning up and one that ignores `SIGTERM`; output complete while the
      watcher holds the pipes; no `/bin/sh`; no listener and no watcher left behind.
- [ ] 8. **`command` and `shell` open:** `parse-action.ts` with every rejected value, `pick-executor.ts`, exports, `defineTask`, `update()`, type tests, docs.
- [ ] 9. `module-messages.ts` and the host in a thread: every field of `ctx`, values, errors, `log()`, a module using
      `parentPort`, a scheduler started with `-e` and with `--input-type`.
- [ ] 10. `module.ts` and its type, not exported yet: load errors, CommonJS, no result, an error after the result, leftover timers, output, a busy loop killed.
- [ ] 11. **`module` opens,** in a thread: parsing, `check-module.ts`, exports, an `update()` that doesn't touch `action`, docs.
- [ ] 12. The host in a process: the tests of 9 and 10, a 30 MB result, flags, a killed scheduler (also during a busy loop), programs it started.
- [ ] 13. **`isolation` opens:** type, parsing, docs. Until then the key is unknown.
- [ ] 14. Example `core-executors`; smoke test with a program, a thread and a process from the packed package, from ESM and
      CommonJS. CI runs both on Windows too (today only on Linux).
- [ ] 15. Versions and everything in "One commit" above; `workspace.md`, `releasing.md`, root README (packages, roadmap).
- [ ] 16. `npm run check`, `npm run examples` and `npm run smoke` green on Windows locally and on CI (Linux and Windows).

**Test notes:**
- Most tests use a fake executor or a fake child, and the fake clock. Real processes, with the system clock, only where the
  system itself is tested: starting Node took about 280 ms on Windows, so those tests share processes and stay under
  10 s in all.
- Tests for one system use `itIf` as in `dst.dst.test.ts`; skipping is banned.
- `.gitignore` lets only `.ts` files through in test folders and examples. The CommonJS fixture is written to a temp folder by
  its test.

## Not in this phase

- A pool of threads, passing memory without copying, memory or CPU limits.
- Choosing another export than the default one: one file per task is enough until someone asks.
- Showing what a task runs in its snapshot: with the dashboard (phase 5), which knows what it needs.
- Relative paths counted from a config file: with the CLI (phase 6).
- Other machines, containers as executors, running a program as another user.
- Your own executors as a public interface.

## Review notes

- **Pass 1 (2026-12-23), three independent reviews:** runtime and persistence; Node processes and threads on both systems, by
  experiment; API, repo rules and order. 5 blockers and about 25 smaller findings, all folded in. The biggest changes:
  - a group gets its whole `killAfter`, not a `SIGKILL` as soon as a shell exits;
  - a result that arrives just before the timeout stands, so finished work isn't retried;
  - `force` is a signal of its own, and `cancel()` wins over a timeout;
  - Node flags are filtered with care: a naive copy made a new process run the scheduler's own `-e` code again;
  - secrets: Node's errors carry the arguments;
  - `ctx.chain` goes without results; `export` was dropped; the build order follows rule 8; the exact type of `action`.
- **Pass 2 (same day), the changed rules, by experiment** on Windows and Linux, with and without an init process: a program
  behind a shell finishes its cleanup, one that ignores `SIGTERM` is killed on time, Node as process 1 costs the whole
  `killAfter` but never a false "still running"; a 30 MB result arrives; flags with `-e`, `--input-type`, `--inspect` and
  `NODE_OPTIONS`; a process module takes its programs along when the scheduler is killed.
- **Pass 3 (same day), a fourth independent review of the rewrite:** 3 blockers and 9 smaller findings, most caused by the
  rewrite and all folded in. `decided()` makes "the result stands" possible; pipes stay open while a program cleans up; a
  thread fails with `--input-type` (reproduced, and an empty `execArgv` fixes it); `action` is read once; types and codes
  come with the code that needs them. The fixes are local. I traced each through `run-task.ts`, `dispatcher.ts` and `update.ts`.
- **Added after pass 3 (same day), on request:** programs no longer go on when the scheduler is killed on Linux or macOS (the watcher
  in D). Tried in `node:24-alpine`: `SIGKILL`, `SIGINT` and `SIGHUP`; 1 and 20 programs; one behind a shell, a busy loop, one that
  ignores `SIGTERM`; 60 runs of 1 MB output, all complete. The script also with `dash` and `bash --posix`. Killing a scheduler that did nothing
  but start programs left one behind in 15 of 36 kills: the gap named in D. Not reviewed by another agent.
- **Verdict:** ready for coding.

## Risks

- **`runTask` changes for everyone.** Step 1 comes first, alone, with the existing tests unchanged.
- **Windows can't ask a program to stop.** Documented; a module can be asked.
- **The watcher wasn't tried on macOS** (no machine here, and CI has none). Its script uses only POSIX `sh`, `kill` and `sleep`.
- **Windows can't find what is left** when a first process ends by itself (a crash, `process.exit()`): its programs go on.
  Documented.
- **`taskkill` is slow** (up to 3.3 s here) and could be missing. Then the first process is killed directly, and the error
  says that others may be left. Fencing has 5 s, so it fits, narrowly.
- **Not tried yet:** Yarn PnP, bundlers, loading through `require()`. The last is in step 14; the others get the clear error.
- **More than 10 busy schedulers in one process** make Node warn about `exit` listeners. Harmless, and rare.

## Changes while building
