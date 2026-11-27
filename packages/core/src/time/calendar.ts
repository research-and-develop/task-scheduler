/**
 * All wall-clock (local time) arithmetic lives here.
 *
 * Calendar dates are handled as plain {year, month, day} values stepped with Date.UTC,
 * which never depends on the time zone. A date only becomes an instant in
 * `fromWallClock`, where the local Date constructor applies the zone's rules:
 * a time inside a DST gap moves forward, and a repeated time resolves to its first occurrence.
 */

/** A calendar date. `month` is 0-11, like Date. */
export interface CalendarDate {
    readonly year: number;
    readonly month: number;
    readonly day: number;
}

export interface WallClock extends CalendarDate {
    readonly hours: number;
    readonly minutes: number;
    readonly seconds: number;
}

export const SECONDS_PER_DAY = 86_400;

/** Local wall-clock fields of an instant. */
export function toWallClock(ms: number): WallClock {
    const date = new Date(ms);
    return {
        year: date.getFullYear(),
        month: date.getMonth(),
        day: date.getDate(),
        hours: date.getHours(),
        minutes: date.getMinutes(),
        seconds: date.getSeconds()
    };
}

/** The instant of a local wall-clock time on a date. */
export function fromWallClock(date: CalendarDate, secondsOfDay = 0): number {
    const hours = Math.floor(secondsOfDay / 3600);
    const minutes = Math.floor((secondsOfDay % 3600) / 60);
    const seconds = secondsOfDay % 60;
    return new Date(date.year, date.month, date.day, hours, minutes, seconds, 0).getTime();
}

/** The calendar date `days` after `date` (negative goes back). Month and year rollover are handled by Date.UTC. */
export function addDays(date: CalendarDate, days: number): CalendarDate {
    const utc = new Date(Date.UTC(date.year, date.month, date.day + days));
    return { year: utc.getUTCFullYear(), month: utc.getUTCMonth(), day: utc.getUTCDate() };
}

/** 0 = Sunday ... 6 = Saturday, matching Date#getDay. */
export function dayOfWeek(date: CalendarDate): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
    return new Date(Date.UTC(date.year, date.month, date.day)).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6;
}

/** Seconds since local midnight of a wall-clock reading. */
export function secondsOfDay(wall: WallClock): number {
    return wall.hours * 3600 + wall.minutes * 60 + wall.seconds;
}

/** The first whole second strictly after `ms`. */
export function nextWholeSecond(ms: number): number {
    return Math.floor(ms / 1000) * 1000 + 1000;
}

/** Number of days in a calendar date's month (28-31). */
export function daysInMonth(date: Pick<CalendarDate, 'year' | 'month'>): number {
    return new Date(Date.UTC(date.year, date.month + 1, 0)).getUTCDate();
}
