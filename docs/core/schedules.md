# Schedules

Every task with a `schedule` gets one of four kinds. `parseSchedule()` turns any accepted input into a frozen,
canonical `Schedule`. It is the only place input is read, and it throws a `ScheduleError` with a `path`
(`schedule.hours`) for anything it can't read.

| Kind | Input | Canonical form |
|---|---|---|
| one-off | `{ at: Date \| string \| number }` | `{ kind: 'once', at }` (epoch ms) |
| interval | `{ every: '5m' }` | `{ kind: 'interval', everyMs }` |
| cron | `{ months, daysOfMonth, days, nth, hours, minutes, seconds }` or `{ cron: '…' }` | `{ kind: 'cron', seconds, minutes, hours, daysOfMonth, months, daysOfWeek }` |
| window | `{ between: '09:00-11:30', days }` | `{ kind: 'window', startSec, endSec, daysOfWeek }` |

Every kind except one-off also takes [`from`, `until` and `times`](#limited-schedules-from-until-times), which the
canonical form adds as optional `from`, `until` (epoch ms) and `times`. They are left out when not set.

## Cron-like fields

| Field | Values | Notes |
|---|---|---|
| `seconds` | 0–59 | |
| `minutes` | 0–59 | |
| `hours` | 0–23 | |
| `days` | 0–7 or names | Day of the week. 0 and 7 are Sunday. Also takes `Mon`, `Mo`, `Monday`, ranges like `Fri-Mon`, `weekdays` and `weekends`. |
| `daysOfMonth` | 1–31, or from the end | `'L'` is the last day, `'L-2'` two days before it. As numbers: `-1` is the last day, `-3` the 3rd-to-last. |
| `nth` | 1–5 or `'last'` | Which occurrence of the weekday in `days`. See [The nth weekday](#the-nth-weekday). |
| `months` | 1–12 or names | `Jan`/`January`, any case, in lists and ranges (`'Jan-Mar'`). |

A field takes a number, an array, or a string with `*`, lists (`1,15`), ranges (`9-17`) and steps (`*/15`, `10-50/10`).

An empty string is rejected rather than read as `*`. When a field comes from an environment variable that may be unset,
pass `undefined` instead (`hours: process.env.HOURS || undefined`): a missing field gets its default.

### Missing fields

Fields are ordered from finest to coarsest: seconds, minutes, hours, day (`days` or `daysOfMonth`), months.

- **Fields finer than the finest one given** default to their minimum: 0, or the 1st for `daysOfMonth`.
- **Coarser fields** default to every value.

| Input | Means |
|---|---|
| `{ hours: 9 }` | 09:00:00 every day |
| `{ minutes: '*/15' }` | every quarter hour, at second 0 |
| `{ daysOfMonth: 15 }` | midnight on the 15th of every month |
| `{ months: 'Jan' }` | midnight on January 1st |
| `{ months: 'Jan', days: 'Mon' }` | midnight on every Monday in January |

### Counting from the end of the month

| Input | Means |
|---|---|
| `{ daysOfMonth: 'L', hours: 18 }` | 18:00 on the last day of every month (31st, 30th, or 28th/29th in February) |
| `{ daysOfMonth: 'L-1' }` | the day before the last |
| `{ daysOfMonth: '1,15,L' }` | the 1st, the 15th and the last day |
| `{ daysOfMonth: [1, -1] }` | the first and the last day, as numbers |

- In a string, `L` and `L-n` (n from 1 to 30) work as list items. A string `'-1'` is rejected: write `'L'`, or the number
  `-1`.
- They can't be used in ranges or steps (`'L-3-L'`, `'L/2'`): list the days (`'L-2,L-1,L'`), or use `nth`.
- The canonical form keeps negatives as they are: `daysOfMonth: [-1, 1, 15]`, sorted with negatives first. A value that
  hits the same day twice (`[1, -31]` in a 31-day month) runs once.

### The nth weekday

```ts
{ days: 'Fri', nth: 'last', hours: 17 }   // the last Friday of every month, 17:00
{ days: 'Tue', nth: [2, 4], hours: 9 }    // the 2nd and 4th Tuesday
{ days: 'Sun', nth: 1, months: 'Mar' }    // the first Sunday in March, midnight
```

- `nth` takes 1 to 5, `'last'`, or a list of those.
- **`days` must be exactly one weekday.** `{ days: 'Mon-Fri', nth: 1 }` is rejected: it would mean the first Monday,
  the first Tuesday and so on, not "the first weekday". Use one task per weekday.
- `nth` can't be combined with `daysOfMonth`, and a `between` window has no day of the month to apply it to.
- It's shorthand: `nth: 2` is `daysOfMonth: '8-14'`, `nth: 5` is `'29-31'`, and `'last'` is the last seven days. The
  canonical form has no `nth` field.
- The 5th occurrence doesn't happen every month, so `{ days: 'Mon', nth: 5 }` skips months with four Mondays.

### All fields must match

`{ days: 'Mon', daysOfMonth: '1-7', hours: 9 }` is **the first Monday of the month** at 09:00. Classic cron differs:
when both day fields are restricted, it runs when *either* one matches. To keep the two from being confused,
a cron string that restricts both is rejected with a message that points to the object form.

### Dates that never happen, or almost never

The next run is searched for at most about 5 years ahead. `add()` checks the day fields against a full 28-year
calendar cycle and rejects, up front:

- **A date that doesn't exist** (`{ daysOfMonth: 31, months: 'Feb' }`, `{ daysOfMonth: 'L-29', months: 'Feb' }`).
- **A date that can go more than 5 years without a run.** February 29 on a Monday, or the 5th Monday of February,
  comes round once in 28 years. 1 January on a Monday can go 11 years (2035, then 2046). The error says how long.

Day 31 in a month that has only 30 days is simply skipped: `{ daysOfMonth: 31 }` runs in January, March, May, …

The 28-year cycle holds from 1901 to 2099. 2100 isn't a leap year, so `{ daysOfMonth: 29, months: 'Feb' }` has an
8-year gap there and finds no next run from 2097 to 2103.

## Cron strings

```ts
{ cron: '0 9 * * Mon-Fri' }        // 5 fields: minute hour day-of-month month day-of-week
{ cron: '*/10 * 8-18 * * *' }      // 6 fields: seconds first
{ cron: '@daily' }                 // @hourly @daily @weekly @monthly @yearly @annually
```

- `?` is the same as `*`.
- Month and day names work, and day-of-week `7` is Sunday.
- Steps work in every field, day-of-week included.
- Day-of-month takes `L` and `L-n`: `{ cron: '0 18 L * *' }` is 18:00 on the last day of the month.
- Day-of-week takes `FRI#3` (the third Friday) and `FRI#L` (the last Friday), with day-of-month `*` or `?`.
  - Only named weekdays work with `#`. Quartz numbers Sunday 1 and this scheduler numbers it 0, so `5#3` and `5L` are
    rejected with a message showing the named form.
  - One weekday only: `MON#1,FRI#L` is rejected.
  - A bare `L` in day-of-week is rejected (Quartz reads it as Saturday).
- Not supported: `W` (nearest weekday), with a message for each form.

## Window schedules

`{ between: '09:00-11:30', days: 'weekdays' }` runs **once per allowed day**, at a random whole second inside the window.
Both ends are inclusive. The random source is the scheduler's `random` option; pin it in tests.

### Windows that cross midnight

`{ between: '22:00-02:00', days: 'Fri' }` is Friday night into Saturday: `days` names the day the window **starts**.

- An end before the start means the window ends the next day. `'22:00-00:00'` ends at midnight.
- `24:00` isn't accepted, so a window can't cover a full 24 hours; `'00:00-23:59:59'` is the longest.
- The canonical form is the same `{ kind: 'window', startSec, endSec, daysOfWeek }`, with `endSec < startSec`.
- Still at most one run per window: a run at 01:30 on Saturday belongs to Friday's window.

**Daylight saving:** a window that spans a clock change has an hour (in Lord Howe, 30 minutes) less or more to pick
from. A window lying wholly inside a spring-forward gap (`'02:10-02:50'` on the night clocks jump from 02:00 to
03:00) has no wall-clock time that day. Both ends shift forward like any other time in the gap, so it runs between
03:10 and 03:50, and `matches()` says false for that run because 03:10–03:50 isn't inside the window by wall time.

## Limited schedules: from, until, times

```ts
{ every: '1h', from: '2026-12-01T09:00', until: '2026-12-24' }   // hourly from 09:00 on 1 Dec to the end of 24 Dec
{ cron: '0 9 * * Mon', times: 4 }                                 // the next four Mondays at 09:00
{ between: '22:00-02:00', days: 'Fri', until: new Date(2027, 0, 1) }
```

They work on `every`, cron-like, cron-string and window schedules; a one-off `{ at }` rejects them.

| Key | Takes | Meaning |
|---|---|---|
| `from` | Date, epoch ms, ISO string | No run before it (inclusive). |
| `until` | Date, epoch ms, ISO string | No run after it (inclusive). Must not be before `from`. A `until` already in the past is not an error: the task is simply `done`. |
| `times` | 1 to 1,000,000 | At most this many runs from the schedule. |

**Dates:**
- An ISO date-time without an offset is local time: `'2026-12-01T09:00'`.
- **A date-only string is a local day:** `from: '2026-12-01'` is local midnight, and `until: '2026-12-24'` is **the end**
  of 24 December, local time. `Date.parse` reads a date-only string as UTC midnight instead; `{ at }` keeps that
  standard reading.
- Cron and window schedules run on whole seconds, so `from` is rounded up and `until` down to a whole second.
- A `from` inside a spring-forward gap moves forward with it, like any other time in the gap.

**How each kind uses them:**
- **`every`:** the first run is at `from`, and later runs count from the end of the previous run. A `from` in the past
  has no effect.
- **Cron:** the first matching time at or after `from`.
- **Window:** windows are cut to `[from, until]` before the random pick, so a window that `until` cuts short still gets
  a run inside the part that's left.

**What `times` counts:** each time the schedule comes due, including occurrences skipped by `overlap`. Startup
(`runOnStart`) and manual (`trigger()`) runs don't count. After the last one the task's status is `done` (`running`
first, while that run is in progress). An `every` task finds out it is done when its last run ends.

**`runOnStart`** ignores `from` and `times`, but respects `until`: once `until` has passed, the startup run is left out.

> **Across restarts:** with a state store (`FileStore`), `times` keeps counting, so a task with `times: 4` restarted
> after two runs runs twice more. Without one, it counts in memory and a restart counts from 0 again. `from` and
> `until` are fixed instants and aren't affected. See [persistence.md](persistence.md).

**Previews and `matches()`:** `nextRuns()` counts its own runs, so it shows the limited series; `nextRun()` assumes
none have happened. `matches()` is false before `from` and after `until`; it can't judge `times`, which needs the
number of runs so far.

## Previewing

| Function | Returns |
|---|---|
| `nextRun(schedule, { after?, last?, random? })` | The next `Date`, or `null` if the schedule has ended. |
| `nextRuns(schedule, count, options)` | Up to `count` (at most 1000) upcoming dates. `every` schedules assume each run takes no time. |
| `describeSchedule(schedule)` | Short English, for listings and logs: `'at 09:00 on weekdays'`, `'every 15 minutes, between 09:00 and 17:59'`, `'at 17:00 on the last Friday of the month'`. |

## Local time and daylight saving

Schedules read the process's local time (`TZ`). See *Time zones and daylight saving* in the
[package README](../../packages/core/README.md) for the rules. Every rule is tested in New York, Sydney, Lord Howe
(a 30-minute shift) and Kolkata.
