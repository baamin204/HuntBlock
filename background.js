// HuntBlock - MV3 service worker.
// Single writer for storage, strict-mode validation, DNR rule sync and alarms.

import {
  STORAGE_KEY,
  HuntBlockError,
  generateId,
  sanitizeStoredState,
  normalizeDomain,
  validateIntervalInput,
  computeScheduleState,
  isIntervalActiveAt,
  getNowMinuteOfWeek,
} from './core.js';

const RULE_ID = 1;
const HEARTBEAT_ALARM = 'huntblock-heartbeat';
const TRANSITION_ALARM = 'huntblock-transition';
const HEARTBEAT_PERIOD_MINUTES = 0.5; // 30 seconds (Chrome 120+)
const WAKE_TIMER_WINDOW_MS = 120000;

const RESOURCE_TYPES = [
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'webtransport',
  'webbundle',
  'other',
];

let lastSyncError = null;
let wakeTimer = null;
let workChain = Promise.resolve();

// Serialize every read-validate-write-sync sequence.
function enqueue(task) {
  const result = workChain.then(task, task);
  workChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

async function loadState() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return sanitizeStoredState(stored[STORAGE_KEY]);
}

async function saveState(state) {
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
}

function refreshExpiredPause(state, nowMs) {
  if (state.pauseUntil !== null && state.pauseUntil <= nowMs) {
    state.pauseUntil = null;
    return true;
  }
  return false;
}

function isPausedNow(state, nowMs) {
  return state.pauseUntil !== null && state.pauseUntil > nowMs;
}

// ---------------------------------------------------------------------------
// DNR
// ---------------------------------------------------------------------------

function sameStringSet(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const set = new Set(a);
  if (set.size !== a.length) return false;
  return b.every((value) => set.has(value));
}

async function syncDNR(state, computed) {
  const shouldBlock = computed.active && state.domains.length > 0;
  const existing = await chrome.declarativeNetRequest.getDynamicRules();

  if (!shouldBlock) {
    if (existing.length > 0) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: existing.map((rule) => rule.id),
      });
    }
    return;
  }

  if (existing.length === 1) {
    const rule = existing[0];
    const condition = rule.condition || {};
    if (
      rule.id === RULE_ID &&
      rule.action &&
      rule.action.type === 'block' &&
      sameStringSet(condition.requestDomains, state.domains) &&
      sameStringSet(condition.resourceTypes, RESOURCE_TYPES)
    ) {
      return;
    }
  }

  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((rule) => rule.id),
    addRules: [
      {
        id: RULE_ID,
        priority: 1,
        action: { type: 'block' },
        condition: {
          requestDomains: [...state.domains],
          resourceTypes: [...RESOURCE_TYPES],
        },
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Alarms and in-process wake timer
// ---------------------------------------------------------------------------

async function ensureHeartbeat() {
  const existing = await chrome.alarms.get(HEARTBEAT_ALARM);
  if (!existing) {
    await chrome.alarms.create(HEARTBEAT_ALARM, {
      periodInMinutes: HEARTBEAT_PERIOD_MINUTES,
    });
  }
}

async function syncAlarms(computed) {
  await ensureHeartbeat();

  const target = computed.nextTransitionAt;
  const existing = await chrome.alarms.get(TRANSITION_ALARM);

  if (Number.isFinite(target) && target > 0) {
    if (!existing || existing.scheduledTime !== target) {
      await chrome.alarms.create(TRANSITION_ALARM, { when: target });
    }
  } else if (existing) {
    await chrome.alarms.clear(TRANSITION_ALARM);
  }
}

function scheduleWakeTimer(computed) {
  if (wakeTimer !== null) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }

  const target = computed.nextTransitionAt;
  if (!Number.isFinite(target)) return;

  const delay = target - Date.now();
  if (delay <= 0 || delay > WAKE_TIMER_WINDOW_MS) return;

  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    enqueue(() => reconcileUnlocked({ manageAlarms: true })).catch((error) => {
      console.error('HuntBlock wake timer failed:', error);
    });
  }, delay + 25);
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

async function reconcileUnlocked({ manageAlarms = true } = {}) {
  const state = await loadState();
  const now = new Date();

  if (refreshExpiredPause(state, now.getTime())) {
    await saveState(state);
  }

  const computed = computeScheduleState(state.schedule, now, state.pauseUntil);

  try {
    await syncDNR(state, computed);
    lastSyncError = null;
  } catch (error) {
    lastSyncError = error && error.message ? error.message : String(error);
    console.error('HuntBlock DNR sync failed:', error);
  }

  if (manageAlarms) {
    try {
      await syncAlarms(computed);
    } catch (error) {
      console.error('HuntBlock alarm sync failed:', error);
    }
    scheduleWakeTimer(computed);
  }

  return { state, computed, now };
}

function toPublicState({ state, computed }) {
  return {
    version: state.version,
    domains: state.domains,
    schedule: state.schedule,
    pauseUntil: computed.paused ? state.pauseUntil : null,
    ruleError: lastSyncError,
    core: computed,
  };
}

// ---------------------------------------------------------------------------
// Strict-mode mutations
// ---------------------------------------------------------------------------

function requirePauseUnlocked(state, nowMs) {
  if (isPausedNow(state, nowMs)) {
    throw new HuntBlockError(
      'PAUSED_LOCKED',
      'تا پایان خاموشی موقت، برنامه هفتگی قابل ویرایش نیست.',
    );
  }
}

function assertNotActiveForDomainDelete(computed) {
  if (computed.active) {
    throw new HuntBlockError(
      'ACTIVE_LOCKED',
      'در بازه فعال، حذف دامنه مجاز نیست. این محدودیت تا پایان بازه ادامه دارد.',
    );
  }
}

async function mutateAddDomain(domainInput) {
  const domain = normalizeDomain(domainInput);
  const state = await loadState();
  const nowMs = Date.now();
  refreshExpiredPause(state, nowMs);

  if (state.domains.includes(domain)) {
    throw new HuntBlockError('DUPLICATE_DOMAIN', 'این دامنه از قبل در فهرست وجود دارد.');
  }

  state.domains.push(domain);
  await saveState(state);
  return toPublicState(await reconcileUnlocked({ manageAlarms: true }));
}

async function mutateDeleteDomain(domainInput) {
  const domain = normalizeDomain(domainInput);
  const state = await loadState();
  const nowMs = Date.now();
  refreshExpiredPause(state, nowMs);

  const computed = computeScheduleState(state.schedule, new Date(nowMs), state.pauseUntil);
  assertNotActiveForDomainDelete(computed);

  const index = state.domains.indexOf(domain);
  if (index === -1) {
    throw new HuntBlockError('NOT_FOUND', 'این دامنه در فهرست وجود ندارد.');
  }

  state.domains.splice(index, 1);
  await saveState(state);
  return toPublicState(await reconcileUnlocked({ manageAlarms: true }));
}

async function mutateAddInterval(payload) {
  const state = await loadState();
  const nowMs = Date.now();
  refreshExpiredPause(state, nowMs);
  requirePauseUnlocked(state, nowMs);

  const fields = validateIntervalInput(payload);
  state.schedule.push({ id: generateId(), ...fields });
  await saveState(state);
  return toPublicState(await reconcileUnlocked({ manageAlarms: true }));
}

async function mutateUpdateInterval(payload) {
  const state = await loadState();
  const nowMs = Date.now();
  refreshExpiredPause(state, nowMs);
  requirePauseUnlocked(state, nowMs);

  const id = payload && payload.id;
  const index = state.schedule.findIndex((interval) => interval.id === id);
  if (index === -1) {
    throw new HuntBlockError('NOT_FOUND', 'این بازه پیدا نشد.');
  }

  const now = new Date(nowMs);
  if (isIntervalActiveAt(state.schedule[index], getNowMinuteOfWeek(now))) {
    throw new HuntBlockError(
      'ACTIVE_LOCKED',
      'این بازه اکنون فعال است و تا پایان آن قابل ویرایش نیست.',
    );
  }

  const fields = validateIntervalInput(payload);
  state.schedule[index] = { id, ...fields };
  await saveState(state);
  return toPublicState(await reconcileUnlocked({ manageAlarms: true }));
}

async function mutateDeleteInterval(payload) {
  const state = await loadState();
  const nowMs = Date.now();
  refreshExpiredPause(state, nowMs);
  requirePauseUnlocked(state, nowMs);

  const id = payload && payload.id;
  const index = state.schedule.findIndex((interval) => interval.id === id);
  if (index === -1) {
    throw new HuntBlockError('NOT_FOUND', 'این بازه پیدا نشد.');
  }

  const now = new Date(nowMs);
  if (isIntervalActiveAt(state.schedule[index], getNowMinuteOfWeek(now))) {
    throw new HuntBlockError(
      'ACTIVE_LOCKED',
      'این بازه اکنون فعال است و تا پایان آن قابل حذف نیست.',
    );
  }

  state.schedule.splice(index, 1);
  await saveState(state);
  return toPublicState(await reconcileUnlocked({ manageAlarms: true }));
}

async function mutateArmPause(expectedPauseUntil) {
  const state = await loadState();
  const now = new Date();
  const nowMs = now.getTime();
  refreshExpiredPause(state, nowMs);

  if (isPausedNow(state, nowMs)) {
    throw new HuntBlockError('ALREADY_PAUSED', 'خاموشی موقت از قبل فعال است.');
  }

  const computed = computeScheduleState(state.schedule, now, null);
  const pauseUntil = computed.pauseTargetUntil;

  // In Active state the target is the end of the current continuous block;
  // in Inactive state it is the end of the next block. An all-week schedule
  // uses the next local midnight so the switch still turns itself back on.
  if (!computed.canPause || !Number.isFinite(pauseUntil)) {
    throw new HuntBlockError(
      'NO_UPCOMING_BLOCK',
      'بازه مسدودسازی در پیش نیست؛ خاموش‌کردن موقت لازم نیست.',
    );
  }

  // The popup sends the target it showed in the confirmation dialog. If a
  // boundary passed while holding/typing, reject instead of silently skipping
  // a different block than the one the user confirmed.
  if (expectedPauseUntil !== undefined && expectedPauseUntil !== null) {
    if (!Number.isFinite(expectedPauseUntil) || expectedPauseUntil !== pauseUntil) {
      throw new HuntBlockError(
        'TARGET_CHANGED',
        'وضعیت زمان‌بندی تغییر کرد؛ لطفاً دوباره تلاش کنید.',
      );
    }
  }

  state.pauseUntil = pauseUntil;
  await saveState(state);
  return toPublicState(await reconcileUnlocked({ manageAlarms: true }));
}

async function mutateCancelPause() {
  const state = await loadState();
  const nowMs = Date.now();
  refreshExpiredPause(state, nowMs);

  if (state.pauseUntil !== null) {
    state.pauseUntil = null;
    await saveState(state);
  }
  return toPublicState(await reconcileUnlocked({ manageAlarms: true }));
}

// ---------------------------------------------------------------------------
// Messages from the popup
// ---------------------------------------------------------------------------

function normalizeError(error) {
  if (error instanceof HuntBlockError) {
    return { code: error.code, message: error.message };
  }
  console.error('HuntBlock unexpected error:', error);
  return { code: 'INTERNAL_ERROR', message: 'خطای پیش‌بینی‌نشده‌ای رخ داد. دوباره تلاش کنید.' };
}

async function handleMessage(message) {
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
    throw new HuntBlockError('BAD_REQUEST', 'درخواست نامعتبر است.');
  }

  switch (message.type) {
    case 'getState':
    case 'sync':
      return enqueue(async () =>
        toPublicState(await reconcileUnlocked({ manageAlarms: false })),
      );

    case 'addDomain':
      return enqueue(() => mutateAddDomain(message.domain));

    case 'deleteDomain':
      return enqueue(() => mutateDeleteDomain(message.domain));

    case 'addInterval':
      return enqueue(() =>
        mutateAddInterval({ start: message.start, end: message.end, days: message.days }),
      );

    case 'updateInterval':
      return enqueue(() =>
        mutateUpdateInterval({
          id: message.id,
          start: message.start,
          end: message.end,
          days: message.days,
        }),
      );

    case 'deleteInterval':
      return enqueue(() => mutateDeleteInterval({ id: message.id }));

    case 'armPause':
      return enqueue(() => mutateArmPause(message.expectedPauseUntil));

    case 'cancelPause':
      return enqueue(() => mutateCancelPause());

    default:
      throw new HuntBlockError('BAD_REQUEST', 'درخواست ناشناخته است.');
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only extension pages of this extension may talk to the service worker.
  if (!sender || sender.id !== chrome.runtime.id) return undefined;

  handleMessage(message).then(
    (state) => sendResponse({ ok: true, state }),
    (error) => sendResponse({ ok: false, error: normalizeError(error) }),
  );
  return true;
});

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

async function boot() {
  return enqueue(async () => {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    if (!stored[STORAGE_KEY]) {
      await saveState(sanitizeStoredState(null));
    }
    return reconcileUnlocked({ manageAlarms: true });
  });
}

function bootSafely() {
  boot().catch((error) => {
    console.error('HuntBlock boot failed:', error);
  });
}

chrome.runtime.onInstalled.addListener(() => {
  bootSafely();
});

chrome.runtime.onStartup.addListener(() => {
  bootSafely();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== HEARTBEAT_ALARM && alarm.name !== TRANSITION_ALARM) return;
  enqueue(() => reconcileUnlocked({ manageAlarms: true })).catch((error) => {
    console.error('HuntBlock alarm handling failed:', error);
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
  enqueue(() => reconcileUnlocked({ manageAlarms: true })).catch((error) => {
    console.error('HuntBlock storage reconciliation failed:', error);
  });
});

// The worker can be started by any event; always re-check the real clock.
bootSafely();
