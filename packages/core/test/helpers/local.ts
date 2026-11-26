/** Epoch ms of a local wall-clock time. Month is 1-12 here, for readable fixtures. */
export function local(year: number, month: number, day: number, hours = 0, minutes = 0, seconds = 0): number {
    return new Date(year, month - 1, day, hours, minutes, seconds, 0).getTime();
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local wall-clock reading of an instant as 'YYYY-MM-DD HH:MM:SS', for readable assertions. */
export function wall(ms: number | Date | null): string | null {
    if (ms === null) return null;
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Monday 20 Nov 2023, the reference day of the original test suite. */
export const MONDAY = { year: 2023, month: 11, day: 20 } as const;
