// HuntBlock - pure scheduling, validation and formatting logic.
// This file has no Chrome dependencies so it can be unit-tested with Node.

export const STORAGE_KEY = 'huntblockState';
export const STATE_VERSION = 1;

export const DAY_MINUTES = 1440;
export const WEEK_MINUTES = 10080;

// JavaScript day numbers: 0 = Sunday ... 6 = Saturday.
// Persian week starts on Saturday.
export const DAY_ORDER = Object.freeze([6, 0, 1, 2, 3, 4, 5]);
export const DAY_NAMES = Object.freeze({
  0: 'یکشنبه',
  1: 'دوشنبه',
  2: 'سه‌شنبه',
  3: 'چهارشنبه',
  4: 'پنجشنبه',
  5: 'جمعه',
  6: 'شنبه',
});

export const PAUSE_HOLD_MS = 20000;
export const PAUSE_PHRASE = 'می‌دانم پشیمان می‌شوم، اما باز هم نظمم را می‌شکنم.';

export class HuntBlockError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HuntBlockError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Digits, times and labels
// ---------------------------------------------------------------------------

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export function faDigits(value) {
  return String(value).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
}

export function mod(value, divisor) {
  return ((value % divisor) + divisor) % divisor;
}

export function generateId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `iv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Converts an "HH:MM" value from <input type="time"> into minutes, or null. */
export function timeInputToMinutes(value) {
  if (typeof value !== 'string') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Converts minutes into the Latin "HH:MM" format used by time inputs. */
export function minutesToTimeInput(minutes) {
  const m = mod(Math.trunc(minutes), DAY_MINUTES);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Formats 0..1440 as Persian clock digits. 1440 is shown as 24:00. */
export function formatClock(minute) {
  if (minute === DAY_MINUTES) return faDigits('24:00');
  const m = mod(Math.trunc(minute), DAY_MINUTES);
  return faDigits(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
}

/** Formats milliseconds as HH:MM:SS (rounded up) with Persian digits. */
export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return faDigits(
    `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
  );
}

/** Human-readable label for an interval definition. */
export function formatIntervalLabel(interval) {
  const start = formatClock(interval.start);
  const end = formatClock(interval.end);

  if (interval.end === interval.start) {
    return `${start} تا ${end} (۲۴ ساعت)`;
  }
  if (interval.end === 0) {
    // e.g. 17:00 -> 00:00 means the end of the same day.
    return `${start} تا ${end}`;
  }
  if (interval.end < interval.start) {
    return `${start} تا ${end} (روز بعد)`;
  }
  return `${start} تا ${end}`;
}

/**
 * Formats an active coverage range expressed in nominal week minutes.
 * startMinute may be negative and endMinute may be greater than a week;
 * both are relative to Sunday 00:00 of the current week.
 */
export function formatWeekRange(range) {
  if (!range) return '—';
  if (range.fullWeek) return 'همه روزها';

  const startDay = Math.floor(range.startMinute / DAY_MINUTES);
  const startMinute = mod(range.startMinute, DAY_MINUTES);

  const rawEndDay = Math.floor(range.endMinute / DAY_MINUTES);
  const rawEndMinute = mod(range.endMinute, DAY_MINUTES);

  // An exact midnight end is shown as 24:00 of the previous day.
  const endDay = rawEndMinute === 0 ? rawEndDay - 1 : rawEndDay;
  const endLabel = rawEndMinute === 0 ? formatClock(DAY_MINUTES) : formatClock(rawEndMinute);

  if (startDay === endDay) {
    return `${formatClock(startMinute)} تا ${endLabel}`;
  }
  return `${DAY_NAMES[mod(startDay, 7)]} ${formatClock(startMinute)} تا ${DAY_NAMES[mod(endDay, 7)]} ${endLabel}`;
}

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------

/**
 * Normalizes user input to a lowercase punycode hostname without a leading www.
 * Throws HuntBlockError('INVALID_DOMAIN') for unusable input.
 */
export function normalizeDomain(input) {
  if (typeof input !== 'string') {
    throw new HuntBlockError('INVALID_DOMAIN', 'دامنه نامعتبر است.');
  }

  let raw = input.trim();
  if (!raw) {
    throw new HuntBlockError('INVALID_DOMAIN', 'دامنه را وارد کنید.');
  }
  if (/\s/.test(raw)) {
    throw new HuntBlockError('INVALID_DOMAIN', 'دامنه نباید فاصله داشته باشد.');
  }

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    raw = `http://${raw}`;
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new HuntBlockError('INVALID_DOMAIN', 'دامنه معتبر نیست. نمونه درست: example.com');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HuntBlockError('INVALID_DOMAIN', 'فقط دامنه‌های وب قابل افزودن هستند.');
  }
  if (url.username || url.password) {
    throw new HuntBlockError('INVALID_DOMAIN', 'دامنه نباید نام کاربری یا رمز داشته باشد.');
  }

  // URL already converts internationalized names to punycode.
  let host = url.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);

  // The requirement treats "example.com" and "www.example.com" as one site.
  // requestDomains matches subdomains too, so store the base form.
  while (host.startsWith('www.') && host.slice(4).includes('.')) {
    host = host.slice(4);
  }

  if (!host || host.length > 253 || !host.includes('.')) {
    throw new HuntBlockError('INVALID_DOMAIN', 'دامنه معتبر نیست. نمونه درست: example.com');
  }

  const labels = host.split('.');
  const validLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  const validTld = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

  if (labels.some((label) => !validLabel.test(label)) || !validTld.test(labels[labels.length - 1])) {
    throw new HuntBlockError('INVALID_DOMAIN', 'دامنه معتبر نیست. نمونه درست: example.com');
  }

  return host;
}

// ---------------------------------------------------------------------------
// Interval validation and sanitization
// ---------------------------------------------------------------------------

/** Validates and normalizes interval fields. Returns {start, end, days}. */
export function validateIntervalInput(input) {
  if (!input || typeof input !== 'object') {
    throw new HuntBlockError('INVALID_INTERVAL', 'اطلاعات بازه نامعتبر است.');
  }

  const { start, end } = input;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= DAY_MINUTES ||
    end < 0 ||
    end >= DAY_MINUTES
  ) {
    throw new HuntBlockError('INVALID_INTERVAL', 'ساعت شروع و پایان را درست وارد کنید.');
  }

  if (!Array.isArray(input.days)) {
    throw new HuntBlockError('INVALID_INTERVAL', 'حداقل یک روز هفته را انتخاب کنید.');
  }

  const uniqueDays = [...new Set(input.days)];
  if (
    uniqueDays.length === 0 ||
    uniqueDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
  ) {
    throw new HuntBlockError('INVALID_INTERVAL', 'حداقل یک روز هفته را انتخاب کنید.');
  }
  uniqueDays.sort((a, b) => a - b);

  return { start, end, days: uniqueDays };
}

/** Builds a default, sanitized storage state from arbitrary input. */
export function sanitizeStoredState(raw) {
  const state = {
    version: STATE_VERSION,
    domains: [],
    schedule: [],
    pauseUntil: null,
  };

  if (!raw || typeof raw !== 'object') return state;

  if (Array.isArray(raw.domains)) {
    for (const candidate of raw.domains) {
      try {
        const domain = normalizeDomain(candidate);
        if (!state.domains.includes(domain)) state.domains.push(domain);
      } catch {
        // Ignore corrupt entries.
      }
    }
  }

  if (Array.isArray(raw.schedule)) {
    const seenIds = new Set();
    for (const candidate of raw.schedule) {
      try {
        const fields = validateIntervalInput(candidate);
        let id =
          candidate && typeof candidate.id === 'string' && candidate.id.length > 0 && candidate.id.length <= 128
            ? candidate.id
            : null;
        if (!id || seenIds.has(id)) {
          do {
            id = generateId();
          } while (seenIds.has(id));
        }
        seenIds.add(id);
        state.schedule.push({ id, ...fields });
      } catch {
        // Ignore corrupt entries.
      }
    }
  }

  if (Number.isFinite(raw.pauseUntil) && raw.pauseUntil > 0) {
    state.pauseUntil = raw.pauseUntil;
  }

  return state;
}

// ---------------------------------------------------------------------------
// Schedule math
// ---------------------------------------------------------------------------

/**
 * If end > start, the interval ends later on the same day.
 * Otherwise it ends on the next day: equal values mean 24 hours, and end 00:00
 * means midnight at the end of the start day.
 */
export function getIntervalEndAbs(interval) {
  return interval.end > interval.start ? interval.end : interval.end + DAY_MINUTES;
}

/** Current local time as integer minutes since Sunday 00:00 (0..10079). */
export function getNowMinuteOfWeek(date) {
  return date.getDay() * DAY_MINUTES + date.getHours() * 60 + date.getMinutes();
}

/** True if any weekly occurrence of this interval covers minuteOfWeek. */
export function isIntervalActiveAt(interval, minuteOfWeek) {
  const endAbs = getIntervalEndAbs(interval);
  const t = minuteOfWeek;

  for (const day of interval.days) {
    const start = day * DAY_MINUTES + interval.start;
    const end = day * DAY_MINUTES + endAbs;
    for (const offset of [-WEEK_MINUTES, 0, WEEK_MINUTES]) {
      if (start + offset <= t && t < end + offset) return true;
    }
  }
  return false;
}

/**
 * Merges all occurrences into sorted, non-overlapping [start, end) segments
 * inside one nominal week [0, 10080). Touching (adjacent) segments are merged.
 * A single interval that crosses the week boundary appears at both ends.
 */
export function getMergedWeekSegments(schedule) {
  const raw = [];

  for (const interval of schedule) {
    const endAbs = getIntervalEndAbs(interval);
    for (const day of interval.days) {
      const start = day * DAY_MINUTES + interval.start;
      let end = day * DAY_MINUTES + endAbs;

      if (end <= WEEK_MINUTES) {
        raw.push({ start, end });
      } else {
        // Crossing Saturday midnight into Sunday.
        raw.push({ start, end: WEEK_MINUTES });
        end -= WEEK_MINUTES;
        raw.push({ start: 0, end });
      }
    }
  }

  if (raw.length === 0) return [];

  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged = [raw[0]];
  for (let i = 1; i < raw.length; i += 1) {
    const current = raw[i];
    const last = merged[merged.length - 1];
    if (current.start <= last.end) {
      if (current.end > last.end) last.end = current.end;
    } else {
      merged.push({ ...current });
    }
  }

  // Segments that wrap across the week boundary stay at both ends here so
  // that per-day coverage stays correct. getExpandedCoverage() joins them
  // again for active-state and countdown calculations.
  return merged;
}

/**
 * Expands merged week segments with copies from the previous and next weeks
 * and merges them again. This makes wrap-around blocks one continuous range.
 * Returned segments lie roughly inside [-10080, 20160].
 */
function getExpandedCoverage(weekSegments) {
  const fullWeek =
    weekSegments.length === 1 &&
    weekSegments[0].start === 0 &&
    weekSegments[0].end === WEEK_MINUTES;

  if (fullWeek) {
    return { fullWeek: true, segments: [{ start: -WEEK_MINUTES, end: WEEK_MINUTES * 2 }] };
  }

  const copies = [];
  for (const offset of [-WEEK_MINUTES, 0, WEEK_MINUTES]) {
    for (const segment of weekSegments) {
      copies.push({ start: segment.start + offset, end: segment.end + offset });
    }
  }
  copies.sort((a, b) => a.start - b.start || a.end - b.end);

  if (copies.length === 0) return { fullWeek: false, segments: [] };

  const merged = [copies[0]];
  for (let i = 1; i < copies.length; i += 1) {
    const current = copies[i];
    const last = merged[merged.length - 1];
    if (current.start <= last.end) {
      if (current.end > last.end) last.end = current.end;
    } else {
      merged.push({ ...current });
    }
  }

  return { fullWeek: false, segments: merged };
}

/**
 * Converts a nominal week minute (relative to Sunday 00:00 of the week that
 * contains `now`) into a local Date. Used for countdowns and alarm targets.
 */
export function dateFromWeekMinute(now, nominalMinute) {
  const dayOffset = Math.floor(nominalMinute / DAY_MINUTES);
  const minuteOfDay = nominalMinute - dayOffset * DAY_MINUTES;

  const target = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - now.getDay() + dayOffset,
    0,
    0,
    0,
    0,
  );
  target.setMinutes(minuteOfDay);
  return target;
}

/** Local midnight at the start of the next calendar day. */
export function getNextLocalMidnight(nowInput = new Date()) {
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
}

/**
 * Computes the complete clock-based state for a schedule at a given moment.
 *
 * pauseUntil is an absolute epoch-ms timestamp. While now < pauseUntil the
 * blocker is paused, regardless of schedule coverage; when it expires, normal
 * schedule evaluation resumes.
 *
 * pauseTargetUntil is the timestamp that armPause would use at this moment:
 * - while a block is active: the end of the current continuous block, or the
 *   next local midnight for an all-week (never-ending) schedule;
 * - while inactive: the end of the next block;
 * - when already paused or when no block exists: null.
 */
export function computeScheduleState(schedule, nowInput = new Date(), pauseUntil = null) {
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  const nowMs = now.getTime();
  const nowMinute = getNowMinuteOfWeek(now);

  const weekSegments = getMergedWeekSegments(schedule);
  const { fullWeek, segments } = getExpandedCoverage(weekSegments);

  let activeSegment = null;
  let nextSegment = null;
  for (const segment of segments) {
    if (segment.start <= nowMinute && nowMinute < segment.end) {
      activeSegment = segment;
      break;
    }
    if (segment.start > nowMinute && nextSegment === null) {
      nextSegment = segment;
    }
  }

  const scheduleActive = Boolean(activeSegment);

  const hasPause = Number.isFinite(pauseUntil) && pauseUntil > 0;
  const pauseActive = hasPause && pauseUntil > nowMs;
  const pauseExpired = hasPause && pauseUntil <= nowMs;

  const active = !pauseActive && scheduleActive;

  const activeRange = fullWeek
    ? { fullWeek: true }
    : activeSegment
      ? { startMinute: activeSegment.start, endMinute: activeSegment.end }
      : null;

  const nextBlock =
    !scheduleActive && nextSegment
      ? { startMinute: nextSegment.start, endMinute: nextSegment.end }
      : null;

  let countdownMs = null;
  let countdownTargetAt = null;
  let nextTransitionAt = null;

  if (pauseActive) {
    countdownTargetAt = pauseUntil;
    countdownMs = Math.max(0, pauseUntil - nowMs);
    nextTransitionAt = pauseUntil;
  } else if (active && activeSegment) {
    countdownTargetAt = dateFromWeekMinute(now, activeSegment.end).getTime();
    countdownMs = Math.max(0, countdownTargetAt - nowMs);
    nextTransitionAt = countdownTargetAt;
  } else if (!active && nextSegment) {
    nextTransitionAt = dateFromWeekMinute(now, nextSegment.start).getTime();
  }

  // A full-week schedule never ends, so while it is running it has no normal
  // countdown/transition. A pause on that schedule does have a countdown and
  // a transition (next local midnight), so keep those values while paused.
  if (fullWeek && !pauseActive) {
    countdownMs = null;
    countdownTargetAt = null;
    nextTransitionAt = null;
  }

  const lockedIds = schedule
    .filter((interval) => pauseActive || isIntervalActiveAt(interval, nowMinute))
    .map((interval) => interval.id);

  // Target timestamp for a new controlled-off request at this moment.
  // Pausing is allowed both while a block is active (skip the rest of the
  // current continuous block) and while inactive (skip the next block).
  let pauseTargetUntil = null;
  if (!pauseActive) {
    if (scheduleActive) {
      pauseTargetUntil = fullWeek
        ? getNextLocalMidnight(now).getTime()
        : dateFromWeekMinute(now, activeSegment.end).getTime();
    } else if (nextSegment) {
      pauseTargetUntil = dateFromWeekMinute(now, nextSegment.end).getTime();
    }
    if (!Number.isFinite(pauseTargetUntil) || pauseTargetUntil <= nowMs) {
      pauseTargetUntil = null;
    }
  }

  const canPause = pauseTargetUntil !== null;

  // While paused: if a block is currently being skipped, show that block;
  // otherwise show the upcoming block whose end is the automatic resume time.
  const skippedRange = pauseActive ? (scheduleActive ? activeRange : nextBlock) : null;

  return {
    nowMs,
    nowMinuteOfWeek: nowMinute,
    scheduleActive,
    active,
    paused: pauseActive,
    pauseExpired,
    pauseUntil: pauseActive ? pauseUntil : null,
    fullWeek,
    activeRange,
    nextBlock,
    skippedRange,
    countdownMs,
    countdownTargetAt,
    nextTransitionAt,
    lockedIds,
    scheduleLocked: pauseActive,
    pauseTargetUntil,
    canPause,
  };
}

/**
 * Returns merged blocked and free ranges (day-local minutes, 0..1440) for one
 * weekday. `day` uses JavaScript numbering (0 = Sunday, 6 = Saturday).
 */
export function getDayCoverage(schedule, day) {
  const merged = getMergedWeekSegments(schedule);
  const dayStart = day * DAY_MINUTES;
  const dayEnd = dayStart + DAY_MINUTES;

  const blocked = [];
  for (const segment of merged) {
    const start = Math.max(segment.start, dayStart);
    const end = Math.min(segment.end, dayEnd);
    if (start < end) blocked.push({ start: start - dayStart, end: end - dayStart });
  }

  const free = [];
  let cursor = 0;
  for (const range of blocked) {
    if (range.start > cursor) free.push({ start: cursor, end: range.start });
    if (range.end > cursor) cursor = range.end;
  }
  if (cursor < DAY_MINUTES) free.push({ start: cursor, end: DAY_MINUTES });

  return { blocked, free };
}

// ---------------------------------------------------------------------------
// Pause phrase
// ---------------------------------------------------------------------------

/**
 * Normalizes Persian text for a forgiving comparison: Arabic/Persian letter
 * variants, half-spaces, diacritics and punctuation are ignored; spacing is
 * collapsed. All words still have to be typed in the correct order.
 */
export function normalizePhrase(text) {
  return String(text ?? '')
    .replace(/[\u064A\u0649]/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\u0640]/g, '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[،,.;؛:!?؟]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPausePhraseCorrect(input) {
  return normalizePhrase(input) === normalizePhrase(PAUSE_PHRASE);
}
