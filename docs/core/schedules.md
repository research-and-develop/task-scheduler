# Schedules

Every task with a `schedule` gets one of four kinds. `parseSchedule()` turns any accepted input into a frozen,
canonical `Schedule`. It is the only place input is read, and it throws a `ScheduleError` with a `path`
(`schedule.hours`) for anything it can't read.

| Kind | Input | Canonical form |
|---|---|---|
| one-off | `{ at: Date \| string \| number }` | `{ kind: 'once', at }` (epoch ms) |
| interval | `{ every: '5m' }` | `{ kind: 'interval', everyMs }` |
| cron | `{ months, daysOfMonth, days, hours, minutes, seconds }` or `{ cron: '…' }` | `{ kind: 'cron', seconds, minutes, hours, daysOfMonth, months, daysOfWeek }` |
| window | `{ between: '09:00-11:30', days }` | `{ kind: 'window', startSec, endSec, daysOfWeek }` |

## Cron-like fields

| Field | Values | Notes |
|---|---|---|
| `seconds` | 0–59 | |
| `minutes` | 0–59 | |
| `hours` | 0–23 | |
| `days` | 0–7 or names | Day of the week. 0 and 7 are Sunday. Also takes `Mon`, `Mo`, `Monday`, ranges like `Fri-Mon`, `weekdays` and `weekends`. |
| `daysOfMonth` | 1–31 | |
| `months` | 1–12 or names | `Jan`/`January`, any case, in lists and ranges (`'Jan-Mar'`). |

A field takes a number, an array, or a string with `*`, lists (`1,15`), ranges (`9-17`) and steps (`*/15`, `10-50/10`).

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

### All fields must match

`{ days: 'Mon', daysOfMonth: '1-7', hours: 9 }` is **the first Monday of the month** at 09:00. Classic cron differs:
when both day fields are restricted, it runs when *either* one matches. To keep the two from being confused,
a cron string that restricts both is rejected with a message that points to the object form.

### Dates that never happen

These are rejected by `add()`, not discovered later:

- **A date that doesn't exist** (`{ daysOfMonth: 31, months: 'Feb' }`, `{ daysOfMonth: 30, months: 2 }`).
- **February 29 on a given weekday**, which comes round once in 28 years.

Day 31 in a month that has only 30 days is simply skipped: `{ daysOfMonth: 31 }` runs in January, March, May, …

## Cron strings

```ts
{ cron: '0 9 * * Mon-Fri' }        // 5 fields: minute hour day-of-month month day-of-week
{ cron: '*/10 * 8-18 * * *' }      // 6 fields: seconds first
{ cron: '@daily' }                 // @hourly @daily @weekly @monthly @yearly @annually
```

- `?` is the same as `*`.
- Month and day names work, and day-of-week `7` is Sunday.
- Steps work in every field, day-of-week included.
- Not supported: `L`, `W`, `#` and `nth weekday`.

## Window schedules

`{ between: '09:00-11:30', days: 'weekdays' }` runs **once per allowed day**, at a random whole second inside the window.
Both ends are inclusive. The random source is the scheduler's `random` option; pin it in tests.

A window that crosses midnight is rejected; use two tasks for now.

## Previewing

| Function | Returns |
|---|---|
| `nextRun(schedule, { after?, last?, random? })` | The next `Date`, or `null` if the schedule has ended. |
| `nextRuns(schedule, count, options)` | Up to `count` (at most 1000) upcoming dates. `every` schedules assume each run takes no time. |
| `describeSchedule(schedule)` | Short English, for listings and logs: `'at 09:00 on weekdays'`, `'every 15 minutes, between 09:00 and 17:59'`. |

## Local time and daylight saving

Schedules read the process's local time (`TZ`). See *Time zones and daylight saving* in the
[package README](../../packages/core/README.md) for the rules. Every rule is tested in New York, Sydney, Lord Howe
(a 30-minute shift) and Kolkata.
