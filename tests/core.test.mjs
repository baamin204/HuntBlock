import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DAY_ORDER,
  PAUSE_PHRASE,
  HuntBlockError,
  computeScheduleState,
  dateFromWeekMinute,
  faDigits,
  formatClock,
  formatDuration,
  formatIntervalLabel,
  formatWeekRange,
  getDayCoverage,
  getMergedWeekSegments,
  getNextLocalMidnight,
  isIntervalActiveAt,
  isPausePhraseCorrect,
  minutesToTimeInput,
  normalizeDomain,
  normalizePhrase,
  sanitizeStoredState,
  timeInputToMinutes,
  validateIntervalInput,
} from '../core.js';

// Sunday 2026-01-04 is used as the start of a fixed local test week.
const WEEK_START = new Date(2026, 0, 4, 0, 0, 0, 0);
assert.equal(WEEK_START.getDay(), 0, 'test week must start on Sunday');

function at(day, hour, minute, second = 0, weekOffset = 0) {
  return new Date(2026, 0, 4 + day + weekOffset * 7, hour, minute, second, 0);
}

let idCounter = 0;
function iv(start, end, days, id = `iv-${++idCounter}`) {
  return { id, start, end, days };
}

function minutes(hour, minute = 0, second = 0) {
  return ((hour * 60 + minute) * 60 + second) * 1000;
}

function fa(text) {
  return faDigits(text);
}

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------

test('normalizeDomain: canonical hostname, www and full URL input', () => {
  assert.equal(normalizeDomain('Example.COM'), 'example.com');
  assert.equal(normalizeDomain('  example.com  '), 'example.com');
  assert.equal(normalizeDomain('www.example.com'), 'example.com');
  assert.equal(normalizeDomain('https://www.Example.com/path?x=1#top'), 'example.com');
  assert.equal(normalizeDomain('http://example.com:8080/foo'), 'example.com');
  assert.equal(normalizeDomain('https://example.com.'), 'example.com');
  assert.equal(normalizeDomain('www.www.example.com'), 'example.com');
  assert.equal(normalizeDomain('blog.example.com'), 'blog.example.com');
  assert.equal(normalizeDomain('sub.www.example.com'), 'sub.www.example.com');
  assert.equal(normalizeDomain('www.com'), 'www.com');
  assert.equal(normalizeDomain('a-b.example.co.uk'), 'a-b.example.co.uk');
});

test('normalizeDomain: IDN input becomes punycode', () => {
  const result = normalizeDomain('https://münich.example/');
  assert.ok(result.startsWith('xn--'), `expected punycode, got ${result}`);
  assert.ok(result.endsWith('.example'));

  const persian = normalizeDomain('تست.ir');
  assert.ok(persian.startsWith('xn--'));
  assert.ok(persian.endsWith('.ir'));
});

test('normalizeDomain: rejects malformed or non-web input', () => {
  const invalid = [
    '',
    '   ',
    'foo',
    'localhost',
    '127.0.0.1',
    'example.com foo',
    'exa_mple.com',
    '-bad.example.com',
    'bad-.example.com',
    'example..com',
    '.example.com',
    'example.c',
    'javascript:alert(1)',
    'ftp://example.com',
    'http://user:pass@example.com',
    'http://',
    'www.',
  ];

  for (const input of invalid) {
    assert.throws(
      () => normalizeDomain(input),
      (error) => error instanceof HuntBlockError && error.code === 'INVALID_DOMAIN',
      `should reject ${JSON.stringify(input)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// Time inputs and interval validation
// ---------------------------------------------------------------------------

test('time conversion round-trips and rejects invalid input', () => {
  assert.equal(timeInputToMinutes('00:00'), 0);
  assert.equal(timeInputToMinutes('09:05'), 545);
  assert.equal(timeInputToMinutes('23:59'), 1439);
  assert.equal(timeInputToMinutes('24:00'), null);
  assert.equal(timeInputToMinutes('9:00'), null);
  assert.equal(timeInputToMinutes('12:60'), null);
  assert.equal(timeInputToMinutes(''), null);
  assert.equal(timeInputToMinutes(null), null);

  assert.equal(minutesToTimeInput(0), '00:00');
  assert.equal(minutesToTimeInput(545), '09:05');
  assert.equal(minutesToTimeInput(1439), '23:59');
  assert.equal(minutesToTimeInput(1440), '00:00');
});

test('validateIntervalInput: normalizes days and accepts equal start/end', () => {
  assert.deepEqual(validateIntervalInput({ start: 540, end: 840, days: [6, 0, 6, 1] }), {
    start: 540,
    end: 840,
    days: [0, 1, 6],
  });
  assert.deepEqual(validateIntervalInput({ start: 540, end: 540, days: [2] }), {
    start: 540,
    end: 540,
    days: [2],
  });
  assert.deepEqual(validateIntervalInput({ start: 0, end: 1439, days: [0] }), {
    start: 0,
    end: 1439,
    days: [0],
  });
});

test('validateIntervalInput: rejects bad values', () => {
  const bad = [
    null,
    {},
    { start: 540, end: 840, days: [] },
    { start: 540, end: 840, days: [7] },
    { start: 540, end: 840, days: [1.5] },
    { start: 540, end: 840, days: '1' },
    { start: 540.5, end: 840, days: [1] },
    { start: -1, end: 840, days: [1] },
    { start: 540, end: 1440, days: [1] },
    { start: 540, end: 840 },
  ];

  for (const input of bad) {
    assert.throws(
      () => validateIntervalInput(input),
      (error) => error instanceof HuntBlockError && error.code === 'INVALID_INTERVAL',
      `should reject ${JSON.stringify(input)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// Basic active state, start/end boundaries and countdown
// ---------------------------------------------------------------------------

test('single interval: explicit start/end boundaries and countdown', () => {
  const schedule = [iv(9 * 60, 14 * 60, [0], 'sun-morning')];

  const before = computeScheduleState(schedule, at(0, 8, 59, 59));
  assert.equal(before.scheduleActive, false);
  assert.equal(before.active, false);
  assert.equal(before.activeRange, null);
  assert.deepEqual(before.nextBlock, { startMinute: 540, endMinute: 840 });
  assert.equal(before.canPause, true);
  assert.equal(before.pauseTargetUntil, at(0, 14, 0, 0).getTime());
  assert.deepEqual(before.lockedIds, []);
  assert.equal(before.countdownMs, null);

  const start = computeScheduleState(schedule, at(0, 9, 0, 0));
  assert.equal(start.active, true);
  assert.deepEqual(start.activeRange, { startMinute: 540, endMinute: 840 });
  assert.equal(start.countdownMs, minutes(5));
  assert.equal(start.lockedIds.includes('sun-morning'), true);
  assert.equal(start.canPause, true);
  assert.equal(start.pauseTargetUntil, at(0, 14, 0, 0).getTime());
  assert.equal(start.nextTransitionAt, at(0, 14, 0, 0).getTime());

  const oneSecondLeft = computeScheduleState(schedule, at(0, 13, 59, 59));
  assert.equal(oneSecondLeft.active, true);
  assert.equal(oneSecondLeft.countdownMs, 1000);

  const thirtySecondsLeft = computeScheduleState(schedule, at(0, 13, 59, 30));
  assert.equal(thirtySecondsLeft.countdownMs, 30000);

  // [start, end): at exactly 14:00 the interval is already over.
  const end = computeScheduleState(schedule, at(0, 14, 0, 0));
  assert.equal(end.scheduleActive, false);
  assert.equal(end.active, false);
  assert.equal(end.countdownMs, null);
  assert.deepEqual(end.lockedIds, []);
  assert.deepEqual(end.nextBlock.startMinute, 540 + 10080);
});

test('formatWeekRange and countdown formats use Persian digits', () => {
  const schedule = [iv(9 * 60, 14 * 60, [0])];
  const state = computeScheduleState(schedule, at(0, 9, 0));
  assert.equal(formatWeekRange(state.activeRange), fa('09:00 تا 14:00'));

  assert.equal(formatDuration(0), fa('00:00:00'));
  assert.equal(formatDuration(999), fa('00:00:01'));
  assert.equal(formatDuration(1000), fa('00:00:01'));
  assert.equal(formatDuration(3661000), fa('01:01:01'));
  assert.equal(formatDuration(25 * 3600 * 1000), fa('25:00:00'));
  assert.equal(formatDuration(-5000), fa('00:00:00'));

  assert.equal(formatClock(0), fa('00:00'));
  assert.equal(formatClock(545), fa('09:05'));
  assert.equal(formatClock(1440), fa('24:00'));
});

// ---------------------------------------------------------------------------
// Two blocks per day and the free gap
// ---------------------------------------------------------------------------

test('two blocks in one day with a free gap; 17:00-00:00 ends at midnight', () => {
  const schedule = [iv(9 * 60, 14 * 60, [0], 'morning'), iv(17 * 60, 0, [0], 'evening')];

  const gap = computeScheduleState(schedule, at(0, 15, 0, 0));
  assert.equal(gap.active, false);
  assert.deepEqual(gap.nextBlock, { startMinute: 1020, endMinute: 1440 });
  assert.equal(gap.canPause, true);

  const evening = computeScheduleState(schedule, at(0, 17, 0, 0));
  assert.equal(evening.active, true);
  assert.deepEqual(evening.activeRange, { startMinute: 1020, endMinute: 1440 });
  assert.equal(evening.countdownMs, minutes(7));
  assert.equal(formatWeekRange(evening.activeRange), fa('17:00 تا 24:00'));
  assert.deepEqual(evening.lockedIds, ['evening']);

  const late = computeScheduleState(schedule, at(0, 23, 59, 59));
  assert.equal(late.active, true);
  assert.equal(late.countdownMs, 1000);

  // 00:00 is the first minute of Monday, after the interval has ended.
  const midnight = computeScheduleState(schedule, at(1, 0, 0, 0));
  assert.equal(midnight.scheduleActive, false);
  assert.equal(midnight.active, false);
  assert.deepEqual(midnight.lockedIds, []);

  const sunday = getDayCoverage(schedule, 0);
  assert.deepEqual(sunday.blocked, [
    { start: 540, end: 840 },
    { start: 1020, end: 1440 },
  ]);
  assert.deepEqual(sunday.free, [
    { start: 0, end: 540 },
    { start: 840, end: 1020 },
  ]);
  assert.deepEqual(getDayCoverage(schedule, 1), {
    blocked: [],
    free: [{ start: 0, end: 1440 }],
  });
});

// ---------------------------------------------------------------------------
// Overlapping and adjacent intervals
// ---------------------------------------------------------------------------

test('overlapping + adjacent intervals merge into one continuous block', () => {
  const schedule = [
    iv(9 * 60, 12 * 60, [0], 'a'),
    iv(11 * 60, 14 * 60, [0], 'b'),
    iv(14 * 60, 16 * 60, [0], 'c'),
  ];

  const merged = getMergedWeekSegments(schedule);
  assert.deepEqual(merged, [{ start: 540, end: 960 }]);

  // 11:30 is inside both a and b; countdown goes to the merged end (16:00).
  const overlapping = computeScheduleState(schedule, at(0, 11, 30, 0));
  assert.equal(overlapping.active, true);
  assert.deepEqual(overlapping.activeRange, { startMinute: 540, endMinute: 960 });
  assert.equal(overlapping.countdownMs, minutes(4, 30));
  assert.deepEqual(overlapping.lockedIds.sort(), ['a', 'b']);

  // 12:30 is only inside b. The already-ended first interval is unlocked.
  const afterFirst = computeScheduleState(schedule, at(0, 12, 30, 0));
  assert.equal(afterFirst.active, true);
  assert.equal(afterFirst.countdownMs, minutes(3, 30));
  assert.deepEqual(afterFirst.lockedIds, ['b']);

  // 13:59 -> next transition is 16:00, not 14:00, because c is adjacent.
  const beforeBoundary = computeScheduleState(schedule, at(0, 13, 59, 0));
  assert.equal(beforeBoundary.active, true);
  assert.equal(beforeBoundary.countdownMs, minutes(2, 1));

  // Exact 14:00: b ends, c is active, blocking never stops.
  const boundary = computeScheduleState(schedule, at(0, 14, 0, 0));
  assert.equal(boundary.active, true);
  assert.deepEqual(boundary.lockedIds, ['c']);
  assert.equal(boundary.countdownMs, minutes(2));

  const end = computeScheduleState(schedule, at(0, 16, 0, 0));
  assert.equal(end.active, false);

  const sunday = getDayCoverage(schedule, 0);
  assert.deepEqual(sunday.blocked, [{ start: 540, end: 960 }]);
  assert.deepEqual(sunday.free, [
    { start: 0, end: 540 },
    { start: 960, end: 1440 },
  ]);
});

test('adjacent intervals alone stay blocked across the touching point', () => {
  const schedule = [iv(9 * 60, 12 * 60, [0], 'first'), iv(12 * 60, 14 * 60, [0], 'second')];

  assert.deepEqual(getMergedWeekSegments(schedule), [{ start: 540, end: 840 }]);

  const atNoon = computeScheduleState(schedule, at(0, 12, 0, 0));
  assert.equal(atNoon.active, true);
  assert.equal(atNoon.countdownMs, minutes(2));
  assert.deepEqual(atNoon.lockedIds, ['second']);
});

// ---------------------------------------------------------------------------
// Overnight intervals and week wrap
// ---------------------------------------------------------------------------

test('overnight interval: days belong to the start day and spill into the next day', () => {
  const schedule = [iv(23 * 60, 2 * 60, [5], 'fri-night')]; // Friday 23:00 -> Saturday 02:00

  // Friday before start.
  const fridayLate = computeScheduleState(schedule, at(5, 22, 59, 0));
  assert.equal(fridayLate.active, false);
  assert.deepEqual(fridayLate.nextBlock, { startMinute: 5 * 1440 + 1380, endMinute: 5 * 1440 + 1560 });

  // Friday 23:30.
  const fridayNight = computeScheduleState(schedule, at(5, 23, 30, 0));
  assert.equal(fridayNight.active, true);
  assert.deepEqual(fridayNight.activeRange, {
    startMinute: 5 * 1440 + 1380,
    endMinute: 5 * 1440 + 1560,
  });
  assert.equal(fridayNight.countdownMs, minutes(2, 30));
  assert.equal(formatWeekRange(fridayNight.activeRange), 'جمعه ۲۳:۰۰ تا شنبه ۰۲:۰۰');
  assert.deepEqual(fridayNight.lockedIds, ['fri-night']);

  // Saturday 01:30: still the Friday occurrence, 30 minutes left.
  const saturdayEarly = computeScheduleState(schedule, at(6, 1, 30, 0));
  assert.equal(saturdayEarly.active, true);
  assert.equal(saturdayEarly.countdownMs, minutes(0, 30));
  assert.equal(formatWeekRange(saturdayEarly.activeRange), 'جمعه ۲۳:۰۰ تا شنبه ۰۲:۰۰');
  assert.deepEqual(saturdayEarly.lockedIds, ['fri-night']);

  // Saturday 02:00 is free.
  const saturdayTwo = computeScheduleState(schedule, at(6, 2, 0, 0));
  assert.equal(saturdayTwo.active, false);

  // Per-day summaries: Friday blocked at the end, Saturday blocked at the start.
  assert.deepEqual(getDayCoverage(schedule, 5).blocked, [{ start: 1380, end: 1440 }]);
  assert.deepEqual(getDayCoverage(schedule, 6).blocked, [{ start: 0, end: 120 }]);
  assert.deepEqual(getDayCoverage(schedule, 6).free, [{ start: 120, end: 1440 }]);
  assert.deepEqual(getDayCoverage(schedule, 4).blocked, []);
});

test('overnight interval crossing Saturday midnight wraps into Sunday correctly', () => {
  const schedule = [iv(23 * 60, 2 * 60, [6], 'sat-night')]; // Saturday 23:00 -> Sunday 02:00

  const weekSegments = getMergedWeekSegments(schedule);
  assert.deepEqual(weekSegments, [
    { start: 0, end: 120 },
    { start: 6 * 1440 + 1380, end: 10080 },
  ]);

  // Saturday 23:30: countdown continues past the week boundary (2.5 hours).
  const saturdayNight = computeScheduleState(schedule, at(6, 23, 30, 0));
  assert.equal(saturdayNight.active, true);
  assert.equal(saturdayNight.countdownMs, minutes(2, 30));
  assert.equal(formatWeekRange(saturdayNight.activeRange), 'شنبه ۲۳:۰۰ تا یکشنبه ۰۲:۰۰');

  // Sunday 01:30 is the continuation of Saturday's block; 30 minutes left.
  const sundayEarly = computeScheduleState(schedule, at(0, 1, 30, 0));
  assert.equal(sundayEarly.active, true);
  assert.equal(sundayEarly.countdownMs, minutes(0, 30));
  assert.deepEqual(sundayEarly.activeRange, { startMinute: -60, endMinute: 120 });
  assert.equal(formatWeekRange(sundayEarly.activeRange), 'شنبه ۲۳:۰۰ تا یکشنبه ۰۲:۰۰');
  assert.deepEqual(sundayEarly.lockedIds, ['sat-night']);
  assert.deepEqual(getDayCoverage(schedule, 0).blocked, [{ start: 0, end: 120 }]);
  assert.deepEqual(getDayCoverage(schedule, 6).blocked, [{ start: 1380, end: 1440 }]);

  // Same state one week later.
  const nextWeekSunday = computeScheduleState(schedule, at(0, 1, 30, 0, 1));
  assert.equal(nextWeekSunday.active, true);
  assert.equal(nextWeekSunday.countdownMs, minutes(0, 30));

  const sundayTwo = computeScheduleState(schedule, at(0, 2, 0, 0, 1));
  assert.equal(sundayTwo.active, false);
});

test('hours are the same each week and use each day independently', () => {
  const schedule = [iv(10 * 60, 11 * 60, [2, 4], 'tue-thu')]; // Tuesday & Thursday

  for (const day of [0, 1, 3, 5, 6]) {
    assert.equal(computeScheduleState(schedule, at(day, 10, 30)).active, false, `day ${day}`);
  }
  for (const day of [2, 4]) {
    assert.equal(computeScheduleState(schedule, at(day, 10, 30)).active, true, `day ${day}`);
    assert.equal(computeScheduleState(schedule, at(day, 10, 30)).countdownMs, minutes(0, 30));
  }
  // Same weekday next week.
  assert.equal(computeScheduleState(schedule, at(2, 10, 30, 0, 1)).active, true);
});

// ---------------------------------------------------------------------------
// 24-hour intervals and the full week
// ---------------------------------------------------------------------------

test('equal start/end means 24 hours starting on the selected day', () => {
  const schedule = [iv(9 * 60, 9 * 60, [1], 'all-day-monday')];

  assert.equal(computeScheduleState(schedule, at(1, 8, 59, 59)).active, false);
  const active = computeScheduleState(schedule, at(1, 9, 0, 0));
  assert.equal(active.active, true);
  assert.equal(active.countdownMs, minutes(24));
  assert.equal(formatWeekRange(active.activeRange), 'دوشنبه ۰۹:۰۰ تا سه‌شنبه ۰۹:۰۰');
  assert.equal(computeScheduleState(schedule, at(2, 8, 59, 59)).active, true);
  assert.equal(computeScheduleState(schedule, at(2, 8, 59, 59)).countdownMs, 1000);
  assert.equal(computeScheduleState(schedule, at(2, 9, 0, 0)).active, false);
  assert.equal(formatIntervalLabel(schedule[0]), fa('09:00 تا 09:00 (۲۴ ساعت)'));

  // The block belongs to Monday only, not Tuesday.
  const activeTuesday = computeScheduleState(schedule, at(2, 1, 0, 0));
  assert.deepEqual(activeTuesday.lockedIds, ['all-day-monday']);
});

test('full-week coverage is always active, has no countdown, and its pause target is the next local midnight', () => {
  const schedule = [iv(0, 0, [0, 1, 2, 3, 4, 5, 6], 'always')];

  for (const date of [at(0, 0, 0), at(3, 12, 0), at(6, 23, 59)]) {
    const state = computeScheduleState(schedule, date);
    assert.equal(state.active, true);
    assert.equal(state.fullWeek, true);
    assert.equal(state.countdownMs, null);
    assert.equal(state.nextTransitionAt, null);
    assert.equal(state.canPause, true);
    assert.equal(state.pauseTargetUntil, getNextLocalMidnight(date).getTime());
    assert.deepEqual(state.activeRange, { fullWeek: true });
    assert.deepEqual(state.lockedIds, ['always']);
    assert.equal(formatWeekRange(state.activeRange), 'همه روزها');
  }
});

test('full 24h coverage across all days merges different intervals into always-active', () => {
  const schedule = [
    iv(0, 0, [0, 1, 2, 3, 4, 5, 6]), // every day 00:00-24:00
  ];
  assert.equal(computeScheduleState(schedule, at(2, 5, 0)).fullWeek, true);
});

// ---------------------------------------------------------------------------
// Strict-mode interval locks
// ---------------------------------------------------------------------------

test('interval lock: active occurrence locks the whole recurring interval; future stays editable', () => {
  const schedule = [
    iv(9 * 60, 14 * 60, [1, 3], 'multi'), // Monday & Wednesday
    iv(17 * 60, 18 * 60, [1], 'future'), // Monday later
    iv(9 * 60, 14 * 60, [2], 'another-day'), // Tuesday
  ];

  // Monday 10:00: multi is active, future is later today, another-day is not now.
  const monday = computeScheduleState(schedule, at(1, 10, 0));
  assert.deepEqual(monday.lockedIds, ['multi']);
  assert.equal(isIntervalActiveAt(schedule[0], 1 * 1440 + 600), true);
  assert.equal(isIntervalActiveAt(schedule[1], 1 * 1440 + 600), false);

  // Monday 17:30: multi's Monday occurrence is over; future is active now.
  const mondayEvening = computeScheduleState(schedule, at(1, 17, 30));
  assert.deepEqual(mondayEvening.lockedIds, ['future']);

  // Tuesday 10:00: only another-day is active. Multi is editable between its occurrences.
  const tuesday = computeScheduleState(schedule, at(2, 10, 0));
  assert.deepEqual(tuesday.lockedIds, ['another-day']);

  // Wednesday 10:00: multi's second occurrence is active and locks the same interval again.
  const wednesday = computeScheduleState(schedule, at(3, 10, 0));
  assert.deepEqual(wednesday.lockedIds, ['multi']);
});

// ---------------------------------------------------------------------------
// Controlled off period (pause)
// ---------------------------------------------------------------------------

test('pause target: end of the next continuous block, including merged intervals', () => {
  const schedule = [
    iv(9 * 60, 12 * 60, [0], 'a'),
    iv(11 * 60, 14 * 60, [0], 'b'),
  ];
  const now = at(0, 8, 0, 0);
  const before = computeScheduleState(schedule, now);
  assert.equal(before.canPause, true);
  assert.deepEqual(before.nextBlock, { startMinute: 540, endMinute: 840 });
  assert.equal(dateFromWeekMinute(now, before.nextBlock.endMinute).getTime(), at(0, 14, 0).getTime());
});

test('pause skips one block and auto-resumes at its end', () => {
  const schedule = [iv(9 * 60, 14 * 60, [0], 'morning'), iv(17 * 60, 0, [0], 'evening')];
  const armTime = at(0, 15, 0, 0);
  const pausedState = computeScheduleState(schedule, armTime, null);
  const pauseUntil = dateFromWeekMinute(armTime, pausedState.nextBlock.endMinute).getTime();
  assert.equal(pauseUntil, at(1, 0, 0, 0).getTime());

  // While still in the free gap.
  const gap = computeScheduleState(schedule, at(0, 16, 0, 0), pauseUntil);
  assert.equal(gap.paused, true);
  assert.equal(gap.active, false);
  assert.equal(gap.scheduleActive, false);
  assert.equal(gap.scheduleLocked, true);
  assert.equal(gap.countdownMs, minutes(8));
  assert.equal(gap.nextTransitionAt, pauseUntil);
  assert.deepEqual(gap.skippedRange, { startMinute: 1020, endMinute: 1440 });
  assert.equal(gap.canPause, false);
  assert.deepEqual(gap.lockedIds.sort(), ['evening', 'morning']);

  // In the middle of the block that should be skipped.
  const skipped = computeScheduleState(schedule, at(0, 18, 0, 0), pauseUntil);
  assert.equal(skipped.paused, true);
  assert.equal(skipped.scheduleActive, true);
  assert.equal(skipped.active, false);
  assert.equal(skipped.countdownMs, minutes(6));
  assert.equal(skipped.scheduleLocked, true);
  assert.deepEqual(skipped.skippedRange, { startMinute: 1020, endMinute: 1440 });
  assert.equal(skipped.activeRange.startMinute, 1020);

  // Just before auto-resume.
  const justBefore = computeScheduleState(schedule, at(0, 23, 59, 59), pauseUntil);
  assert.equal(justBefore.paused, true);
  assert.equal(justBefore.active, false);
  assert.equal(justBefore.countdownMs, 1000);

  // At the exact resume time the pause is expired and the block is over.
  const resume = computeScheduleState(schedule, at(1, 0, 0, 0), pauseUntil);
  assert.equal(resume.pauseExpired, true);
  assert.equal(resume.paused, false);
  assert.equal(resume.active, false);
  assert.equal(resume.scheduleLocked, false);

  // Pause is gone; next week's block blocks normally again.
  const nextWeek = computeScheduleState(schedule, at(0, 9, 0, 0, 1), pauseUntil);
  assert.equal(nextWeek.paused, false);
  assert.equal(nextWeek.active, true);

  // Manual early resume: evaluating the same paused time without pauseUntil blocks immediately.
  const resumedInsideSkippedBlock = computeScheduleState(schedule, at(0, 18, 0, 0), null);
  assert.equal(resumedInsideSkippedBlock.active, true);
  assert.equal(resumedInsideSkippedBlock.countdownMs, minutes(6));
});

test('pause armed in a free gap before a block on the next day', () => {
  const schedule = [iv(9 * 60, 10 * 60, [1], 'monday-morning')];
  const armTime = at(0, 23, 0, 0); // Sunday 23:00
  const state = computeScheduleState(schedule, armTime);
  assert.equal(state.canPause, true);
  const pauseUntil = dateFromWeekMinute(armTime, state.nextBlock.endMinute).getTime();
  assert.equal(pauseUntil, at(1, 10, 0, 0).getTime());

  const skipped = computeScheduleState(schedule, at(1, 9, 30, 0), pauseUntil);
  assert.equal(skipped.paused, true);
  assert.equal(skipped.scheduleActive, true);
  assert.equal(skipped.active, false);
  assert.equal(skipped.countdownMs, minutes(0, 30));

  const resumed = computeScheduleState(schedule, at(1, 10, 0, 0), pauseUntil);
  assert.equal(resumed.paused, false);
  assert.equal(resumed.pauseExpired, true);
  assert.equal(resumed.active, false);

  // Without the pause, 09:30 is blocked.
  assert.equal(computeScheduleState(schedule, at(1, 9, 30, 0), null).active, true);
});

test('pause from inside an active block targets its end and auto-resumes there', () => {
  const schedule = [iv(9 * 60, 14 * 60, [0], 'active-block')];
  const atTen = at(0, 10, 0, 0);

  const activeState = computeScheduleState(schedule, atTen);
  assert.equal(activeState.scheduleActive, true);
  assert.equal(activeState.active, true);
  assert.equal(activeState.nextBlock, null);
  assert.equal(activeState.canPause, true);
  assert.equal(activeState.pauseTargetUntil, at(0, 14, 0, 0).getTime());

  const pauseUntil = activeState.pauseTargetUntil;

  // Confirm while Active: blocking stops immediately, but clock coverage remains.
  const paused = computeScheduleState(schedule, atTen, pauseUntil);
  assert.equal(paused.paused, true);
  assert.equal(paused.scheduleActive, true);
  assert.equal(paused.active, false);
  assert.equal(paused.scheduleLocked, true);
  assert.equal(paused.canPause, false);
  assert.equal(paused.pauseTargetUntil, null);
  assert.equal(paused.pauseUntil, pauseUntil);
  assert.equal(paused.countdownMs, minutes(4));
  assert.equal(paused.nextTransitionAt, pauseUntil);
  assert.deepEqual(paused.skippedRange, { startMinute: 540, endMinute: 840 });
  assert.deepEqual(paused.lockedIds, ['active-block']);

  const oneSecondLeft = computeScheduleState(schedule, at(0, 13, 59, 59), pauseUntil);
  assert.equal(oneSecondLeft.paused, true);
  assert.equal(oneSecondLeft.active, false);
  assert.equal(oneSecondLeft.countdownMs, 1000);

  // At the block end the pause expires and the blocker is normal Inactive again.
  const atEnd = computeScheduleState(schedule, at(0, 14, 0, 0), pauseUntil);
  assert.equal(atEnd.pauseExpired, true);
  assert.equal(atEnd.paused, false);
  assert.equal(atEnd.scheduleActive, false);
  assert.equal(atEnd.active, false);
  assert.equal(atEnd.skippedRange, null);

  // Next week's occurrence blocks normally (pause was not persisted past its end).
  const nextWeek = computeScheduleState(schedule, at(0, 10, 0, 0, 1), pauseUntil);
  assert.equal(nextWeek.active, true);
});

test('pause from inside overlapping and adjacent blocks covers the whole merged remainder', () => {
  const schedule = [
    iv(9 * 60, 12 * 60, [0], 'a'),
    iv(11 * 60, 14 * 60, [0], 'b'),
    iv(14 * 60, 16 * 60, [0], 'c'),
  ];

  const atEleven = computeScheduleState(schedule, at(0, 11, 0, 0));
  assert.equal(atEleven.active, true);
  assert.equal(atEleven.canPause, true);
  assert.equal(atEleven.pauseTargetUntil, at(0, 16, 0, 0).getTime()); // merged end, not 12:00 or 14:00
  const pauseUntil = atEleven.pauseTargetUntil;

  const atNoon = computeScheduleState(schedule, at(0, 12, 0, 0), pauseUntil);
  assert.equal(atNoon.paused, true);
  assert.equal(atNoon.scheduleActive, true);
  assert.equal(atNoon.active, false);
  assert.equal(atNoon.countdownMs, minutes(4));
  assert.deepEqual(atNoon.skippedRange, { startMinute: 540, endMinute: 960 });
  assert.deepEqual(atNoon.lockedIds, ['a', 'b', 'c']);

  // At 14:00 a and b are over, but c is active; the pause keeps blocking off.
  const atFourteen = computeScheduleState(schedule, at(0, 14, 0, 0), pauseUntil);
  assert.equal(atFourteen.paused, true);
  assert.equal(atFourteen.scheduleActive, true);
  assert.equal(atFourteen.active, false);
  assert.equal(atFourteen.countdownMs, minutes(2));

  const atEnd = computeScheduleState(schedule, at(0, 16, 0, 0), pauseUntil);
  assert.equal(atEnd.paused, false);
  assert.equal(atEnd.pauseExpired, true);
  assert.equal(atEnd.active, false);
});

test('pause from inside an overnight active block spans midnight and resumes at its end', () => {
  const schedule = [iv(23 * 60, 2 * 60, [5], 'fri-night')]; // Friday 23:00 -> Saturday 02:00
  const fridayNight = at(5, 23, 30, 0);

  const activeState = computeScheduleState(schedule, fridayNight);
  assert.equal(activeState.active, true);
  assert.equal(activeState.canPause, true);
  assert.equal(activeState.pauseTargetUntil, at(6, 2, 0, 0).getTime());
  const pauseUntil = activeState.pauseTargetUntil;

  const paused = computeScheduleState(schedule, fridayNight, pauseUntil);
  assert.equal(paused.paused, true);
  assert.equal(paused.active, false);
  assert.equal(paused.countdownMs, minutes(2, 30));
  assert.deepEqual(paused.skippedRange, {
    startMinute: 5 * 1440 + 1380,
    endMinute: 5 * 1440 + 1560,
  });

  // After midnight it is still the same skipped block.
  const afterMidnight = computeScheduleState(schedule, at(6, 1, 59, 59), pauseUntil);
  assert.equal(afterMidnight.paused, true);
  assert.equal(afterMidnight.scheduleActive, true);
  assert.equal(afterMidnight.active, false);
  assert.equal(afterMidnight.countdownMs, 1000);

  const atEnd = computeScheduleState(schedule, at(6, 2, 0, 0), pauseUntil);
  assert.equal(atEnd.pauseExpired, true);
  assert.equal(atEnd.paused, false);
  assert.equal(atEnd.active, false);
});

test('full-week schedule pause lasts until the next local midnight, then turns back on', () => {
  const schedule = [iv(0, 0, [0, 1, 2, 3, 4, 5, 6], 'always')];
  const noon = at(3, 12, 0, 0);

  const activeState = computeScheduleState(schedule, noon);
  assert.equal(activeState.active, true);
  assert.equal(activeState.fullWeek, true);
  assert.equal(activeState.canPause, true);
  assert.equal(activeState.pauseTargetUntil, at(4, 0, 0, 0).getTime());
  const pauseUntil = activeState.pauseTargetUntil;

  const paused = computeScheduleState(schedule, noon, pauseUntil);
  assert.equal(paused.paused, true);
  assert.equal(paused.scheduleActive, true);
  assert.equal(paused.active, false);
  assert.equal(paused.scheduleLocked, true);
  assert.equal(paused.countdownMs, minutes(12));
  assert.deepEqual(paused.skippedRange, { fullWeek: true });
  assert.deepEqual(paused.lockedIds, ['always']);

  const lastSecond = computeScheduleState(schedule, at(3, 23, 59, 59, 0), pauseUntil);
  assert.equal(lastSecond.paused, true);
  assert.equal(lastSecond.active, false);
  assert.equal(lastSecond.countdownMs, 1000);

  // Midnight: the pause expires and the full-week block turns on again.
  const midnight = computeScheduleState(schedule, at(4, 0, 0, 0), pauseUntil);
  assert.equal(midnight.pauseExpired, true);
  assert.equal(midnight.paused, false);
  assert.equal(midnight.scheduleActive, true);
  assert.equal(midnight.active, true);
  assert.equal(midnight.fullWeek, true);
  assert.equal(midnight.canPause, true);
  assert.equal(midnight.pauseTargetUntil, at(5, 0, 0, 0).getTime());
});

test('pause target is null when there is no schedule; an inactive period targets the next block', () => {
  const activeSchedule = [iv(9 * 60, 14 * 60, [0])];

  const empty = computeScheduleState([], at(0, 10, 0));
  assert.equal(empty.active, false);
  assert.equal(empty.canPause, false);
  assert.equal(empty.pauseTargetUntil, null);
  assert.equal(empty.nextBlock, null);
  assert.equal(empty.nextTransitionAt, null);

  // A block that ended half an hour ago cannot be paused retroactively; next week's block is targeted.
  const afterBlock = computeScheduleState(activeSchedule, at(0, 14, 30));
  assert.equal(afterBlock.canPause, true);
  assert.equal(afterBlock.nextBlock.startMinute, 540 + 10080);
  assert.equal(afterBlock.pauseTargetUntil, at(0, 14, 0, 0, 1).getTime());
});

// ---------------------------------------------------------------------------
// Day coverage merging
// ---------------------------------------------------------------------------

test('getDayCoverage merges overlaps and handles overnight spill in both days', () => {
  const schedule = [
    iv(9 * 60, 12 * 60, [6], 'a'),
    iv(11 * 60, 14 * 60, [6], 'b'),
    iv(23 * 60, 2 * 60, [6], 'c'),
  ];

  const saturday = getDayCoverage(schedule, 6);
  assert.deepEqual(saturday.blocked, [
    { start: 540, end: 840 },
    { start: 1380, end: 1440 },
  ]);
  assert.deepEqual(saturday.free, [
    { start: 0, end: 540 },
    { start: 840, end: 1380 },
  ]);

  const sunday = getDayCoverage(schedule, 0);
  assert.deepEqual(sunday.blocked, [{ start: 0, end: 120 }]);
  assert.deepEqual(sunday.free, [{ start: 120, end: 1440 }]);
});

test('getDayCoverage returns a full free day for an empty schedule and no free time for a full day', () => {
  assert.deepEqual(getDayCoverage([], 3), {
    blocked: [],
    free: [{ start: 0, end: 1440 }],
  });

  assert.deepEqual(getDayCoverage([iv(0, 0, [3])], 3), {
    blocked: [{ start: 0, end: 1440 }],
    free: [],
  });
});

// ---------------------------------------------------------------------------
// Formatting and phrase
// ---------------------------------------------------------------------------

test('interval labels explain overnight, 24h and midnight endings', () => {
  assert.equal(formatIntervalLabel(iv(9 * 60, 14 * 60, [0])), fa('09:00 تا 14:00'));
  assert.equal(formatIntervalLabel(iv(17 * 60, 0, [0])), fa('17:00 تا 00:00'));
  assert.equal(formatIntervalLabel(iv(23 * 60, 2 * 60, [0])), `${fa('23:00 تا 02:00')} (روز بعد)`);
  assert.equal(formatIntervalLabel(iv(9 * 60, 9 * 60, [0])), `${fa('09:00 تا 09:00')} (۲۴ ساعت)`);
  assert.equal(formatIntervalLabel(iv(0, 0, [0])), `${fa('00:00 تا 00:00')} (۲۴ ساعت)`);
});

test('week day order starts on Saturday and contains all seven days', () => {
  assert.deepEqual(DAY_ORDER, [6, 0, 1, 2, 3, 4, 5]);
  assert.equal(new Set(DAY_ORDER).size, 7);
});

test('pause phrase requires the full sentence but ignores letter variants and punctuation', () => {
  assert.equal(
    PAUSE_PHRASE,
    'می‌دانم پشیمان می‌شوم، اما باز هم نظمم را می‌شکنم.',
  );
  assert.equal(isPausePhraseCorrect(PAUSE_PHRASE), true);

  // No half-spaces, no punctuation.
  assert.equal(isPausePhraseCorrect('میدانم پشیمان میشوم اما باز هم نظمم را میشکنم'), true);
  // Arabic yeh/kaf variants and extra spaces.
  assert.equal(
    isPausePhraseCorrect('  ميدانم   پشيمان ميشوم ، اما باز هم نظمم را مي‌شكنم  '),
    true,
  );

  assert.equal(isPausePhraseCorrect(''), false);
  assert.equal(isPausePhraseCorrect('می‌دانم پشیمان می‌شوم'), false);
  assert.equal(isPausePhraseCorrect('می‌دانم پشیمان می‌شوم اما باز هم نظمم را'), false);
  assert.equal(isPausePhraseCorrect('نظمم را می‌شکنم اما باز هم می‌دانم پشیمان می‌شوم'), false);
  assert.equal(isPausePhraseCorrect('می‌دانم پشیمان می‌شوم اما باز هم نظمم را می‌شکنم نه'), false);
  assert.equal(isPausePhraseCorrect(`${PAUSE_PHRASE}✓`), false);

  assert.equal(normalizePhrase('مـی‌دانم'), 'میدانم'); // tatweel removed
});

// ---------------------------------------------------------------------------
// Stored state sanitization
// ---------------------------------------------------------------------------

test('sanitizeStoredState drops corrupt entries, deduplicates and generates ids', () => {
  const raw = {
    version: 99,
    domains: ['Example.com', 'www.example.com', 'bad domain', 'https://www.test.org/x', null, 42, 'blog.test.org'],
    schedule: [
      { id: 'one', start: 540, end: 840, days: [6, 6, 0] },
      { id: 'one', start: 600, end: 700, days: [1] }, // duplicate id
      { start: 0, end: 0, days: [2, 2] }, // missing id, duplicate days
      { id: 'bad', start: 0, end: 2000, days: [1] },
      { id: 'bad-days', start: 0, end: 10, days: [] },
      null,
    ],
    pauseUntil: 'not-a-number',
  };

  const state = sanitizeStoredState(raw);

  assert.equal(state.version, 1);
  assert.deepEqual(state.domains, ['example.com', 'test.org', 'blog.test.org']);
  assert.equal(state.pauseUntil, null);
  assert.equal(state.schedule.length, 3);

  assert.equal(state.schedule[0].id, 'one');
  assert.deepEqual(state.schedule[0].days, [0, 6]);
  assert.notEqual(state.schedule[1].id, 'one');
  assert.ok(state.schedule[1].id.length > 0);
  assert.deepEqual(state.schedule[1].days, [1]);
  assert.ok(state.schedule[2].id.length > 0);
  assert.equal(new Set(state.schedule.map((item) => item.id)).size, 3);

  const empty = sanitizeStoredState(null);
  assert.deepEqual(empty, { version: 1, domains: [], schedule: [], pauseUntil: null });

  assert.equal(sanitizeStoredState({ pauseUntil: 123456789 }).pauseUntil, 123456789);
  assert.equal(sanitizeStoredState({ pauseUntil: -5 }).pauseUntil, null);
});
