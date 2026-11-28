// Reminder scheduling. No DOM access, so it runs in Node tests too.
//
// A reminder looks like:
// {
//   date: 'YYYY-MM-DD',          // first occurrence (local date)
//   time: 'HH:mm' | null,        // null = all day (fires at 09:00)
//   repeat: {
//     freq: 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly',
//     interval: 1,               // every N days / weeks / months / years
//     weekdays: [0..6],          // weekly only, 0 = Sunday
//     monthDay: 1..31,           // monthly and yearly
//     month: 1..12,              // yearly only
//   },
//   doneThrough: ISO | null,     // occurrences up to and including this one are done
// }

const DAY_MS = 86400000;
const MAX_DAYS_TO_SEARCH = 366 * 20;

export const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const pad = (n) => String(n).padStart(2, '0');

export function localDateString(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// First occurrence as a Date.
export function startOf(reminder) {
  const [y, m, d] = reminder.date.split('-').map(Number);
  const [hh, mm] = (reminder.time || '09:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0);
}

const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7));
const dayDiff = (a, b) => Math.round((b - a) / DAY_MS); // robust across DST changes

// Next occurrence strictly after `after`, or null if there is none.
export function nextOccurrence(reminder, after = new Date()) {
  const start = startOf(reminder);
  const rep = reminder.repeat || { freq: 'none' };

  if (!rep.freq || rep.freq === 'none') {
    return start > after ? start : null;
  }

  const interval = Math.max(1, Number(rep.interval) || 1);
  const [hh, mm] = (reminder.time || '09:00').split(':').map(Number);
  const startDay = dayStart(start);
  const weekdays = rep.weekdays?.length ? rep.weekdays : [start.getDay()];
  const monthDay = rep.monthDay || start.getDate();
  const month = rep.month || start.getMonth() + 1;

  // Interval is always counted from the first occurrence, never from "now".
  const matches = (d) => {
    switch (rep.freq) {
      case 'daily':
        return dayDiff(startDay, d) % interval === 0;
      case 'weekly': {
        const weeks = Math.round(dayDiff(mondayOf(startDay), mondayOf(d)) / 7);
        return weeks % interval === 0 && weekdays.includes(d.getDay());
      }
      case 'monthly': {
        const months = (d.getFullYear() - startDay.getFullYear()) * 12 + d.getMonth() - startDay.getMonth();
        return months % interval === 0 && d.getDate() === monthDay;
      }
      case 'yearly':
        return (d.getFullYear() - startDay.getFullYear()) % interval === 0
          && d.getMonth() + 1 === month
          && d.getDate() === monthDay;
      default:
        return false;
    }
  };

  let from = dayStart(after);
  if (from < startDay) from = startDay;

  for (let i = 0; i < MAX_DAYS_TO_SEARCH; i++) {
    const d = addDays(from, i);
    if (!matches(d)) continue;
    const candidate = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0);
    if (candidate > after) return candidate;
  }
  return null;
}

// Next occurrence the user has not marked as done, as seen at `now`.
export function nextFor(reminder, now = new Date()) {
  if (!reminder) return null;
  const done = reminder.doneThrough ? new Date(reminder.doneThrough) : null;
  const after = done && done > now ? done : now;
  return nextOccurrence(reminder, after);
}

// Human-readable repeat description, e.g. "Every 2 weeks on Mon, Wed".
export function describeRepeat(reminder) {
  const rep = reminder.repeat || {};
  const n = Math.max(1, rep.interval || 1);
  const start = startOf(reminder);
  switch (rep.freq) {
    case 'daily':
      return n === 1 ? 'Every day' : `Every ${n} days`;
    case 'weekly': {
      const days = (rep.weekdays?.length ? rep.weekdays : [start.getDay()])
        .slice()
        .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
        .map((d) => WEEKDAY_NAMES[d])
        .join(', ');
      return `${n === 1 ? 'Every week' : `Every ${n} weeks`} on ${days}`;
    }
    case 'monthly':
      return `${n === 1 ? 'Every month' : `Every ${n} months`} on day ${rep.monthDay || start.getDate()}`;
    case 'yearly':
      return `${n === 1 ? 'Every year' : `Every ${n} years`} on ${MONTH_NAMES[(rep.month || start.getMonth() + 1) - 1]} ${rep.monthDay || start.getDate()}`;
    default:
      return 'Does not repeat';
  }
}
