// HuntBlock - popup UI controller.
// The popup never writes storage directly; every mutation goes through the
// service worker so strict-mode validation cannot be bypassed by editing DOM.

import {
  DAY_ORDER,
  DAY_NAMES,
  PAUSE_HOLD_MS,
  PAUSE_PHRASE,
  isPausePhraseCorrect,
  faDigits,
  formatClock,
  formatDuration,
  formatIntervalLabel,
  formatWeekRange,
  getDayCoverage,
  minutesToTimeInput,
  timeInputToMinutes,
} from './core.js';

const POLL_INTERVAL_MS = 500;

const $ = (id) => document.getElementById(id);

// Tabs and panels
const tabButtons = Array.from(document.querySelectorAll('.tab'));
const panels = Array.from(document.querySelectorAll('.panel'));

// Global
const noticeEl = $('notice');

// Dashboard
const statusBadge = $('statusBadge');
const statusDetail = $('statusDetail');
const currentRange = $('currentRange');
const countdownLabel = $('countdownLabel');
const countdownEl = $('countdown');
const blockedCountEl = $('blockedCount');
const activeLockNote = $('activeLockNote');
const pausePanel = $('pausePanel');
const pauseTargetLabel = $('pauseTargetLabel');
const pauseTarget = $('pauseTarget');
const pauseResumeAt = $('pauseResumeAt');
const resumeBtn = $('resumeBtn');
const offPanel = $('offPanel');
const offHint = $('offHint');
const holdBtn = $('holdBtn');
const holdLabel = $('holdLabel');
const holdFill = $('holdFill');
const offUnavailable = $('offUnavailable');

// Schedule
const scheduleLockNote = $('scheduleLockNote');
const addIntervalBtn = $('addIntervalBtn');
const intervalForm = $('intervalForm');
const intervalFormTitle = $('intervalFormTitle');
const intervalStart = $('intervalStart');
const intervalEnd = $('intervalEnd');
const dayCheckboxes = $('dayCheckboxes');
const intervalFormError = $('intervalFormError');
const saveIntervalBtn = $('saveIntervalBtn');
const cancelIntervalBtn = $('cancelIntervalBtn');
const scheduleIntro = $('scheduleIntro');
const weekList = $('weekList');

// Websites
const domainForm = $('domainForm');
const domainInput = $('domainInput');
const addDomainBtn = $('addDomainBtn');
const domainError = $('domainError');
const domainsNote = $('domainsNote');
const domainList = $('domainList');

// Pause dialog
const pauseDialog = $('pauseDialog');
const pauseDialogSummary = $('pauseDialogSummary');
const pausePhrase = $('pausePhrase');
const phraseInput = $('phraseInput');
const pauseDialogError = $('pauseDialogError');
const pauseConfirmBtn = $('pauseConfirmBtn');
const pauseCancelBtn = $('pauseCancelBtn');

// ---------------------------------------------------------------------------
// Local UI state
// ---------------------------------------------------------------------------

let currentState = null;
let activeTab = 'dashboard';

let pollBusy = false;
let pollAgain = false;

// { text, tone, source } - source is 'connection' | 'rule' | 'lifecycle' | 'user'
let notice = null;

let editingId = null;
let formBusy = false;
let domainBusy = false;
let scheduleSignature = '';
let domainsSignature = '';
let resumeBusy = false;
let modalBusy = false;
let dialogMessageKind = null;
let dialogExpectedPauseUntil = null;

// Hold gesture state
const hold = {
  active: false,
  start: 0,
  raf: 0,
  timeout: 0,
};

// ---------------------------------------------------------------------------
// Messaging and notices
// ---------------------------------------------------------------------------

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          const error = new Error('ارتباط با بخش پس‌زمینهٔ افزونه برقرار نشد.');
          error.code = 'CONNECTION';
          reject(error);
          return;
        }
        if (!response) {
          const error = new Error('پاسخی از بخش پس‌زمینه دریافت نشد.');
          error.code = 'CONNECTION';
          reject(error);
          return;
        }
        if (!response.ok) {
          const error = new Error(
            response.error && response.error.message ? response.error.message : 'خطای نامشخص',
          );
          error.code = response.error && response.error.code ? response.error.code : 'UNKNOWN';
          reject(error);
          return;
        }
        resolve(response.state);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function renderNotice() {
  if (!notice || !notice.text) {
    noticeEl.hidden = true;
    noticeEl.textContent = '';
    noticeEl.removeAttribute('data-tone');
    return;
  }
  noticeEl.textContent = notice.text;
  noticeEl.dataset.tone = notice.tone || 'info';
  noticeEl.hidden = false;
}

function setNotice(text, tone = 'info', source = 'user') {
  notice = text ? { text, tone, source } : null;
  renderNotice();
}

function clearNoticeBySource(source) {
  if (notice && notice.source === source) {
    notice = null;
    renderNotice();
  }
}

function clearUserNotices() {
  if (notice && notice.source !== 'connection' && notice.source !== 'rule') {
    notice = null;
    renderNotice();
  }
}

function syncRuleNotice(state) {
  if (state.ruleError) {
    if (!notice || notice.source === 'connection' || notice.source === 'rule') {
      setNotice(
        'اعمال قانون مسدودسازی با خطا مواجه شد؛ افزونه دوباره تلاش می‌کند.',
        'warn',
        'rule',
      );
    }
  } else {
    clearNoticeBySource('rule');
  }
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

async function refreshState() {
  if (pollBusy) {
    pollAgain = true;
    return;
  }
  pollBusy = true;
  try {
    const state = await sendMessage({ type: 'getState' });
    clearNoticeBySource('connection');
    applyState(state);
  } catch (error) {
    setNotice(
      'ارتباط با بخش پس‌زمینهٔ افزونه برقرار نشد. دوباره تلاش می‌شود…',
      'error',
      'connection',
    );
  } finally {
    pollBusy = false;
    if (pollAgain) {
      pollAgain = false;
      setTimeout(() => {
        void refreshState();
      }, 0);
    }
  }
}

function applyState(state) {
  currentState = state;

  syncRuleNotice(state);

  // The confirmation dialog is valid in Active and normal Inactive while a
  // target block exists. If another action paused the blocker, or the target
  // disappeared, close it. Otherwise keep its summary and target up to date
  // while the user is typing.
  if (pauseDialog.open) {
    if (state.core.paused) {
      closePauseDialog();
    } else if (!state.core.canPause) {
      closePauseDialog();
      setNotice(
        'بازهٔ مسدودسازی در پیش نیست؛ خاموش‌کردن موقت لازم نیست.',
        'warn',
        'lifecycle',
      );
    } else {
      updatePauseDialogContent();
    }
  }

  // Schedule edits are frozen during the controlled off period.
  if (state.core.scheduleLocked && !intervalForm.hidden) {
    closeIntervalForm();
  }
  if (editingId && state.core.lockedIds.includes(editingId)) {
    closeIntervalForm();
    setNotice('این بازه اکنون فعال شد و دیگر قابل ویرایش نیست.', 'error', 'lifecycle');
  }

  if (hold.active && !state.core.canPause) {
    cancelHold();
  }

  renderDashboard();
  renderSchedule();
  renderWebsites();
}

// ---------------------------------------------------------------------------
// General formatting helpers
// ---------------------------------------------------------------------------

function formatResumeLabel(epochMs) {
  const date = new Date(epochMs);
  const dayName = DAY_NAMES[date.getDay()];
  const minute = date.getHours() * 60 + date.getMinutes();
  return `${dayName} ساعت ${formatClock(minute)}`;
}

function makeEl(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function switchTab(name) {
  if (!['dashboard', 'schedule', 'websites'].includes(name)) return;
  activeTab = name;

  for (const tab of tabButtons) {
    const active = tab.dataset.tab === name;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of panels) {
    panel.hidden = panel.id !== `panel-${name}`;
  }

  if (name !== 'dashboard') {
    cancelHold();
  }
  clearUserNotices();
}

function setupTabs() {
  tabButtons.forEach((tab, index) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      // RTL tabs: ArrowLeft moves to the next tab visually to the left.
      const step = event.key === 'ArrowLeft' ? 1 : -1;
      const nextIndex = (index + step + tabButtons.length) % tabButtons.length;
      const next = tabButtons[nextIndex];
      next.focus();
      switchTab(next.dataset.tab);
    });
  });
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function renderDashboard() {
  if (!currentState) return;
  const core = currentState.core;

  let badgeText = 'Inactive';
  let badgeClass = 'inactive';
  let detail;

  if (core.paused) {
    badgeText = 'Inactive';
    badgeClass = 'paused';
    detail = 'خاموشی موقت فعال است؛ بلاکر در حال حاضر مسدود نمی‌کند.';
  } else if (core.active) {
    badgeText = 'Active';
    badgeClass = 'active';
    detail = 'سایت‌ها در حال مسدودسازی هستند.';
  } else {
    detail = currentState.schedule.length
      ? 'هیچ بازهٔ مسدودسازی فعال نیست.'
      : 'برنامهٔ هفتگی هنوز تنظیم نشده است.';
  }

  statusBadge.textContent = badgeText;
  statusBadge.className = `badge ${badgeClass}`;
  statusDetail.textContent = detail;

  if (core.active) {
    currentRange.textContent = core.fullWeek
      ? 'همه روزها'
      : core.activeRange
        ? formatWeekRange(core.activeRange)
        : '—';
    countdownLabel.textContent = 'زمان باقی‌مانده تا پایان';
    countdownEl.textContent = core.countdownMs === null ? '—' : formatDuration(core.countdownMs);
  } else if (core.paused) {
    currentRange.textContent = '—';
    countdownLabel.textContent = 'زمان باقی‌مانده تا روشن‌شدن خودکار';
    countdownEl.textContent = core.countdownMs === null ? '—' : formatDuration(core.countdownMs);
  } else {
    currentRange.textContent = '—';
    countdownLabel.textContent = 'زمان باقی‌مانده';
    countdownEl.textContent = '—';
  }

  blockedCountEl.textContent = faDigits(String(core.active ? currentState.domains.length : 0));

  activeLockNote.hidden = !core.active;
  pausePanel.hidden = !core.paused;
  offPanel.hidden = core.paused || !core.canPause;
  offUnavailable.hidden = core.paused || core.canPause;

  if (core.paused) {
    if (core.skippedRange && core.skippedRange.fullWeek) {
      pauseTargetLabel.textContent = 'پوشش تمام‌وقت';
      pauseTarget.textContent = 'تا پایان امروز';
    } else {
      pauseTargetLabel.textContent = core.scheduleActive
        ? 'بازهٔ در حال رد شدن'
        : 'بازهٔ بعدی که رد می‌شود';
      pauseTarget.textContent = core.skippedRange ? formatWeekRange(core.skippedRange) : '—';
    }
    pauseResumeAt.textContent = currentState.pauseUntil
      ? formatResumeLabel(currentState.pauseUntil)
      : '—';
    resumeBtn.disabled = resumeBusy;
  } else {
    resumeBtn.disabled = false;
  }

  if (!offPanel.hidden) {
    if (core.active) {
      offHint.textContent = core.fullWeek
        ? 'پوشش تمام‌وقت است؛ بلاکر تا پایان امروز خاموش می‌شود و ساعت ۰۰:۰۰ خودکار روشن می‌شود.'
        : `بلاکر تا پایان بازهٔ فعلی (${formatWeekRange(core.activeRange)}) خاموش می‌شود و سپس خودکار روشن می‌شود.`;
    } else {
      offHint.textContent = core.nextBlock
        ? `بازهٔ بعدی (${formatWeekRange(core.nextBlock)}) رد می‌شود و در پایان آن بلاکر خودکار روشن می‌شود.`
        : '';
    }
    if (!hold.active) {
      holdLabel.textContent = 'برای خاموش‌کردن موقت، ۲۰ ثانیه نگه دارید';
      holdFill.style.width = '0%';
      holdBtn.classList.remove('holding');
    }
  }
}

// ---------------------------------------------------------------------------
// Hold gesture and pause dialog
// ---------------------------------------------------------------------------

function isHoldAllowed() {
  return Boolean(
    currentState &&
      currentState.core.canPause &&
      !currentState.core.paused &&
      !pauseDialog.open,
  );
}

function resetHoldVisual() {
  holdBtn.classList.remove('holding');
  holdFill.style.width = '0%';
  holdLabel.textContent = 'برای خاموش‌کردن موقت، ۲۰ ثانیه نگه دارید';
}

function cancelHold({ resetVisual = true } = {}) {
  if (hold.raf) cancelAnimationFrame(hold.raf);
  if (hold.timeout) clearTimeout(hold.timeout);
  hold.raf = 0;
  hold.timeout = 0;
  hold.active = false;
  holdBtn.classList.remove('holding');
  if (resetVisual) resetHoldVisual();
}

function beginHold(event) {
  if (event) {
    if (event.type === 'pointerdown') {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.isPrimary === false) return;
    }
  }
  if (hold.active || !isHoldAllowed()) return;
  if (event) event.preventDefault();

  hold.active = true;
  hold.start = performance.now();
  holdBtn.classList.add('holding');

  const tick = () => {
    if (!hold.active) return;
    const elapsed = performance.now() - hold.start;
    const ratio = Math.min(1, elapsed / PAUSE_HOLD_MS);
    holdFill.style.width = `${Math.round(ratio * 1000) / 10}%`;
    const remaining = Math.max(1, Math.ceil((PAUSE_HOLD_MS - elapsed) / 1000));
    holdLabel.textContent = `نگه دارید… ${faDigits(remaining)} ثانیه`;
    if (elapsed < PAUSE_HOLD_MS) {
      hold.raf = requestAnimationFrame(tick);
    }
  };
  tick();

  hold.timeout = setTimeout(() => {
    finishHold();
  }, PAUSE_HOLD_MS + 30);
}

function finishHold() {
  if (!hold.active) return;
  const elapsed = performance.now() - hold.start;
  const remaining = PAUSE_HOLD_MS - elapsed;
  if (remaining > 5) {
    if (hold.timeout) clearTimeout(hold.timeout);
    hold.timeout = setTimeout(() => finishHold(), remaining + 5);
    return;
  }

  if (hold.raf) cancelAnimationFrame(hold.raf);
  if (hold.timeout) clearTimeout(hold.timeout);
  hold.raf = 0;
  hold.timeout = 0;
  hold.active = false;
  holdBtn.classList.remove('holding');
  holdFill.style.width = '100%';
  holdLabel.textContent = '۲۰ ثانیه کامل شد';

  if (isHoldAllowed()) {
    openPauseDialog();
  } else {
    resetHoldVisual();
  }
}

function setupHold() {
  holdBtn.addEventListener('pointerdown', (event) => {
    beginHold(event);
  });
  holdBtn.addEventListener('pointerleave', () => {
    if (hold.active) cancelHold();
  });
  holdBtn.addEventListener('pointerup', () => {
    if (hold.active) cancelHold();
  });
  holdBtn.addEventListener('pointercancel', () => {
    if (hold.active) cancelHold();
  });
  holdBtn.addEventListener('dragstart', (event) => event.preventDefault());

  // Keyboard hold (Space / Enter).
  holdBtn.addEventListener('keydown', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (event.repeat) return;
    if (hold.active) return;
    beginHold();
  });
  holdBtn.addEventListener('keyup', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (hold.active) cancelHold();
  });
  holdBtn.addEventListener('blur', () => {
    if (hold.active) cancelHold();
  });

  window.addEventListener('pointerup', () => {
    if (hold.active) cancelHold();
  });
  window.addEventListener('pointercancel', () => {
    if (hold.active) cancelHold();
  });
  window.addEventListener('blur', () => {
    if (hold.active) cancelHold();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && hold.active) cancelHold();
  });
}

function setDialogMessage(message, kind = 'error') {
  dialogMessageKind = message ? kind : null;
  pauseDialogError.textContent = message || '';
  pauseDialogError.classList.toggle('is-hint', kind === 'hint');
  pauseDialogError.hidden = !message;
}

function resetDialogFields() {
  phraseInput.value = '';
  modalBusy = false;
  dialogExpectedPauseUntil = null;
  pauseConfirmBtn.disabled = true;
  pauseConfirmBtn.textContent = 'خاموش‌کردن';
  setDialogMessage('');
}

function updatePhraseMatch() {
  const matches = isPausePhraseCorrect(phraseInput.value);
  pauseConfirmBtn.disabled = modalBusy || !matches;
}

function getPauseDialogSummary(core) {
  if (core.active) {
    if (core.fullWeek) {
      return 'بلاکر همین حالا خاموش می‌شود و تا پایان امروز (ساعت ۰۰:۰۰) خاموش می‌ماند؛ سپس خودکار روشن می‌شود. تا آن زمان برنامهٔ هفتگی قابل ویرایش نیست.';
    }
    const range = core.activeRange ? formatWeekRange(core.activeRange) : '';
    return `بلاکر همین حالا خاموش می‌شود و در پایان بازهٔ فعلی (${range}) خودکار روشن می‌شود. تا آن زمان برنامهٔ هفتگی قابل ویرایش نیست.`;
  }

  return core.nextBlock
    ? `با این کار فقط بازهٔ ${formatWeekRange(core.nextBlock)} رد می‌شود. در پایان این بازه بلاکر خودکار روشن می‌شود و تا آن زمان برنامهٔ هفتگی قابل ویرایش نیست.`
    : '';
}

function updatePauseDialogContent() {
  if (!currentState || !currentState.core.canPause) return;
  pauseDialogSummary.textContent = getPauseDialogSummary(currentState.core);
  dialogExpectedPauseUntil = currentState.core.pauseTargetUntil;
}

function openPauseDialog() {
  if (!currentState || !currentState.core.canPause) return;

  cancelHold();

  pausePhrase.textContent = PAUSE_PHRASE;
  resetDialogFields();
  updatePauseDialogContent();

  if (!pauseDialog.open) {
    if (typeof pauseDialog.showModal === 'function') {
      pauseDialog.showModal();
    } else {
      pauseDialog.setAttribute('open', '');
    }
  }
  phraseInput.focus();
}

function closePauseDialog() {
  if (pauseDialog.open) {
    if (typeof pauseDialog.close === 'function') {
      pauseDialog.close();
    } else {
      pauseDialog.removeAttribute('open');
    }
  }
  resetDialogFields();
}

async function confirmPause() {
  if (modalBusy || !isPausePhraseCorrect(phraseInput.value)) return;

  modalBusy = true;
  pauseConfirmBtn.disabled = true;
  pauseConfirmBtn.textContent = 'در حال اعمال…';
  setDialogMessage('');

  try {
    const state = await sendMessage({
      type: 'armPause',
      expectedPauseUntil: dialogExpectedPauseUntil,
    });
    closePauseDialog();
    clearUserNotices();
    applyState(state);
  } catch (error) {
    modalBusy = false;
    pauseConfirmBtn.textContent = 'خاموش‌کردن';

    if (
      error.code === 'TARGET_CHANGED' ||
      error.code === 'ALREADY_PAUSED' ||
      error.code === 'NO_UPCOMING_BLOCK'
    ) {
      closePauseDialog();
      setNotice(error.message || 'خاموش‌کردن ممکن نیست.', 'error', 'lifecycle');
      await refreshState();
    } else {
      setDialogMessage(error.message || 'خطا در خاموش‌کردن بلاکر.', 'error');
      updatePhraseMatch();
    }
  }
}

function setupPauseDialog() {
  pausePhrase.textContent = PAUSE_PHRASE;

  pauseCancelBtn.addEventListener('click', () => {
    closePauseDialog();
  });

  pauseConfirmBtn.addEventListener('click', () => {
    void confirmPause();
  });

  // Click on the backdrop cancels (unless a request is in flight).
  pauseDialog.addEventListener('click', (event) => {
    if (event.target === pauseDialog && !modalBusy) closePauseDialog();
  });

  pauseDialog.addEventListener('cancel', (event) => {
    if (modalBusy) {
      event.preventDefault();
      return;
    }
    // The default action closes the dialog; reset fields when 'close' fires.
  });

  pauseDialog.addEventListener('close', () => {
    resetDialogFields();
  });

  phraseInput.addEventListener('input', () => {
    if (dialogMessageKind === 'hint') setDialogMessage('');
    updatePhraseMatch();
  });
  phraseInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
  });

  const blockPaste = (event) => {
    event.preventDefault();
    setDialogMessage('کپی و چسباندن غیرفعال است؛ جمله را خودتان تایپ کنید.', 'hint');
  };
  phraseInput.addEventListener('paste', blockPaste);
  phraseInput.addEventListener('drop', (event) => {
    event.preventDefault();
    setDialogMessage('کپی و چسباندن غیرفعال است؛ جمله را خودتان تایپ کنید.', 'hint');
  });

  const blockCopy = (event) => event.preventDefault();
  pausePhrase.addEventListener('copy', blockCopy);
  pausePhrase.addEventListener('cut', blockCopy);
  pausePhrase.addEventListener('contextmenu', blockCopy);
  pausePhrase.addEventListener('dragstart', blockCopy);
}

async function resumeNow() {
  if (!currentState || !currentState.core.paused || resumeBusy) return;

  resumeBusy = true;
  resumeBtn.disabled = true;
  try {
    const state = await sendMessage({ type: 'cancelPause' });
    if (state.core.active) {
      setNotice('بلاکر روشن شد و بازهٔ در حال اجرا دوباره مسدودسازی را آغاز کرد.', 'success', 'lifecycle');
    } else {
      setNotice('بلاکر روشن شد.', 'success', 'lifecycle');
    }
    applyState(state);
  } catch (error) {
    setNotice(error.message || 'خطا در روشن‌کردن بلاکر.', 'error', 'lifecycle');
    await refreshState();
  } finally {
    resumeBusy = false;
    resumeBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

function showIntervalError(message) {
  intervalFormError.textContent = message || '';
  intervalFormError.hidden = !message;
}

function getSelectedDays() {
  return Array.from(dayCheckboxes.querySelectorAll('input[type="checkbox"]:checked')).map((input) =>
    Number(input.value),
  );
}

function closeIntervalForm() {
  intervalForm.hidden = true;
  editingId = null;
  showIntervalError('');
  if (currentState) {
    const locked = Boolean(currentState.core.scheduleLocked);
    addIntervalBtn.hidden = locked;
    addIntervalBtn.disabled = locked;
  }
}

function openIntervalForm(interval = null) {
  if (!currentState) return;
  if (currentState.core.scheduleLocked) {
    setNotice('در خاموشی موقت، برنامهٔ هفتگی قابل ویرایش نیست.', 'warn', 'lifecycle');
    return;
  }
  if (interval && currentState.core.lockedIds.includes(interval.id)) {
    setNotice('این بازه اکنون فعال است و تا پایان آن قابل ویرایش نیست.', 'error', 'lifecycle');
    return;
  }

  editingId = interval ? interval.id : null;
  intervalFormTitle.textContent = interval ? 'ویرایش بازه' : 'افزودن بازه';
  intervalStart.value = interval ? minutesToTimeInput(interval.start) : '';
  intervalEnd.value = interval ? minutesToTimeInput(interval.end) : '';

  const selectedDays = new Set(interval ? interval.days : []);
  for (const checkbox of dayCheckboxes.querySelectorAll('input[type="checkbox"]')) {
    checkbox.checked = selectedDays.has(Number(checkbox.value));
  }

  showIntervalError('');
  intervalForm.hidden = false;
  addIntervalBtn.hidden = true;
  intervalStart.focus();
}

async function submitIntervalForm(event) {
  event.preventDefault();
  if (formBusy || !currentState) return;

  if (currentState.core.scheduleLocked) {
    showIntervalError('در خاموشی موقت، برنامهٔ هفتگی قفل است.');
    return;
  }

  const start = timeInputToMinutes(intervalStart.value);
  const end = timeInputToMinutes(intervalEnd.value);
  if (start === null || end === null) {
    showIntervalError('ساعت شروع و پایان را کامل وارد کنید.');
    return;
  }

  const days = getSelectedDays();
  if (days.length === 0) {
    showIntervalError('حداقل یک روز هفته را انتخاب کنید.');
    return;
  }

  const idAtSubmit = editingId;
  if (idAtSubmit && currentState.core.lockedIds.includes(idAtSubmit)) {
    showIntervalError('این بازه اکنون فعال است و تا پایان آن قابل ویرایش نیست.');
    return;
  }

  formBusy = true;
  saveIntervalBtn.disabled = true;
  cancelIntervalBtn.disabled = true;
  saveIntervalBtn.textContent = 'در حال ذخیره…';

  try {
    const message = idAtSubmit
      ? { type: 'updateInterval', id: idAtSubmit, start, end, days }
      : { type: 'addInterval', start, end, days };
    const state = await sendMessage(message);
    closeIntervalForm();
    clearUserNotices();
    applyState(state);
  } catch (error) {
    showIntervalError(error.message || 'خطا در ذخیرهٔ بازه.');
    if (error.code === 'ACTIVE_LOCKED' || error.code === 'PAUSED_LOCKED' || error.code === 'NOT_FOUND') {
      await refreshState();
    }
  } finally {
    formBusy = false;
    saveIntervalBtn.disabled = false;
    cancelIntervalBtn.disabled = false;
    saveIntervalBtn.textContent = 'ذخیره';
  }
}

async function deleteInterval(interval) {
  if (!currentState) return;
  if (currentState.core.scheduleLocked || currentState.core.lockedIds.includes(interval.id)) return;

  try {
    const state = await sendMessage({ type: 'deleteInterval', id: interval.id });
    if (editingId === interval.id) closeIntervalForm();
    clearUserNotices();
    applyState(state);
  } catch (error) {
    setNotice(error.message || 'خطا در حذف بازه.', 'error', 'lifecycle');
    await refreshState();
  }
}

function buildRangeGroup(labelText, ranges, kind, emptyText) {
  const group = makeEl('div', 'range-group');
  group.append(makeEl('span', `range-label ${kind}`, labelText));

  const values = makeEl('div', 'range-values');
  if (ranges.length === 0) {
    values.append(makeEl('span', 'range-chip none', emptyText));
  } else {
    for (const range of ranges) {
      values.append(
        makeEl('span', 'range-chip', `${formatClock(range.start)} تا ${formatClock(range.end)}`),
      );
    }
  }
  group.append(values);
  return group;
}

function buildDayCard(day, schedule, core, today) {
  const card = makeEl('section', 'day-card');

  const head = makeEl('div', 'day-head');
  head.append(makeEl('h3', '', DAY_NAMES[day]));
  if (day === today) head.append(makeEl('span', 'day-today', 'امروز'));
  card.append(head);

  const coverage = getDayCoverage(schedule, day);
  card.append(buildRangeGroup('مسدود', coverage.blocked, 'blocked', 'بدون بازهٔ مسدود'));
  card.append(buildRangeGroup('آزاد', coverage.free, 'free', 'بدون زمان آزاد'));

  const intervals = schedule.filter((interval) => interval.days.includes(day));
  if (intervals.length === 0) return card;

  const list = makeEl('ul', 'rule-list');
  for (const interval of intervals) {
    const item = makeEl('li', 'rule-item');

    const main = makeEl('div', 'rule-main');
    main.append(makeEl('span', 'rule-time', formatIntervalLabel(interval)));

    const locked = core.lockedIds.includes(interval.id);
    const scheduleLocked = Boolean(core.scheduleLocked);

    if (locked) {
      const badge = makeEl('span', 'rule-badge locked', scheduleLocked ? 'قفل (خاموشی موقت)' : 'قفل (فعال)');
      badge.title = scheduleLocked
        ? 'تا پایان خاموشی موقت، برنامهٔ هفتگی قابل ویرایش نیست.'
        : 'این بازه اکنون فعال است و تا پایان آن قابل ویرایش یا حذف نیست.';
      main.append(badge);
    }

    if (interval.days.length > 1) {
      const multi = makeEl('span', 'rule-badge multi', 'چندروزه');
      multi.title = `روزهای انتخاب‌شده: ${interval.days.map((d) => DAY_NAMES[d]).join('، ')}`;
      main.append(multi);
    }

    const actions = makeEl('div', 'rule-actions');
    const editBtn = makeEl('button', 'btn btn-small', 'ویرایش');
    editBtn.type = 'button';
    editBtn.disabled = locked || scheduleLocked;
    if (editBtn.disabled) {
      editBtn.title = scheduleLocked
        ? 'در خاموشی موقت قابل ویرایش نیست.'
        : 'بازهٔ فعال تا پایان خود قابل ویرایش نیست.';
    }
    editBtn.addEventListener('click', () => openIntervalForm(interval));

    const deleteBtn = makeEl('button', 'btn btn-small btn-danger-ghost', 'حذف');
    deleteBtn.type = 'button';
    deleteBtn.disabled = locked || scheduleLocked;
    if (deleteBtn.disabled) {
      deleteBtn.title = scheduleLocked
        ? 'در خاموشی موقت قابل حذف نیست.'
        : 'بازهٔ فعال تا پایان خود قابل حذف نیست.';
    }
    deleteBtn.addEventListener('click', () => {
      void deleteInterval(interval);
    });

    actions.append(editBtn, deleteBtn);
    item.append(main, actions);
    list.append(item);
  }
  card.append(list);
  return card;
}

function renderSchedule() {
  if (!currentState) return;

  const core = currentState.core;
  const scheduleLocked = Boolean(core.scheduleLocked);

  scheduleLockNote.hidden = !scheduleLocked;
  addIntervalBtn.disabled = scheduleLocked;
  addIntervalBtn.hidden = scheduleLocked || !intervalForm.hidden;

  const today = new Date().getDay();
  const schedule = currentState.schedule;
  const signature = JSON.stringify({
    schedule,
    lockedIds: core.lockedIds,
    scheduleLocked,
    today,
  });
  if (signature === scheduleSignature) return;
  scheduleSignature = signature;

  weekList.replaceChildren();
  scheduleIntro.hidden = schedule.length === 0;

  if (schedule.length === 0) {
    weekList.append(
      makeEl(
        'p',
        'empty-state',
        'هنوز بازه‌ای تعریف نشده است. با دکمهٔ «افزودن بازه» اولین بازه را بسازید.',
      ),
    );
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const day of DAY_ORDER) {
    fragment.append(buildDayCard(day, schedule, core, today));
  }
  weekList.append(fragment);
}

function setupSchedule() {
  for (const day of DAY_ORDER) {
    const label = makeEl('label', 'day-check');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'intervalDays';
    checkbox.value = String(day);
    label.append(checkbox, makeEl('span', '', DAY_NAMES[day]));
    dayCheckboxes.append(label);
  }

  addIntervalBtn.addEventListener('click', () => openIntervalForm(null));
  cancelIntervalBtn.addEventListener('click', () => closeIntervalForm());
  intervalForm.addEventListener('submit', (event) => {
    void submitIntervalForm(event);
  });
}

// ---------------------------------------------------------------------------
// Websites
// ---------------------------------------------------------------------------

function showDomainError(message) {
  domainError.textContent = message || '';
  domainError.hidden = !message;
}

async function submitDomainForm(event) {
  event.preventDefault();
  if (domainBusy) return;

  const raw = domainInput.value;
  if (!raw.trim()) {
    showDomainError('دامنه را وارد کنید.');
    domainInput.focus();
    return;
  }

  domainBusy = true;
  addDomainBtn.disabled = true;
  addDomainBtn.textContent = 'در حال افزودن…';
  showDomainError('');

  try {
    const state = await sendMessage({ type: 'addDomain', domain: raw });
    domainInput.value = '';
    clearUserNotices();
    applyState(state);
  } catch (error) {
    showDomainError(error.message || 'خطا در افزودن دامنه.');
  } finally {
    domainBusy = false;
    addDomainBtn.disabled = false;
    addDomainBtn.textContent = 'افزودن';
  }
}

async function removeDomain(domain) {
  try {
    const state = await sendMessage({ type: 'deleteDomain', domain });
    showDomainError('');
    clearUserNotices();
    applyState(state);
  } catch (error) {
    showDomainError(error.message || 'خطا در حذف دامنه.');
    await refreshState();
  }
}

function renderWebsites() {
  if (!currentState) return;

  const core = currentState.core;
  const canDelete = !core.active;
  const paused = Boolean(core.paused);

  const signature = JSON.stringify({
    domains: currentState.domains,
    canDelete,
    paused,
  });
  if (signature === domainsSignature) return;
  domainsSignature = signature;

  if (core.active) {
    domainsNote.textContent =
      'در بازهٔ فعال، حذف دامنه قفل است؛ افزودن دامنه مجاز است و بلافاصله اعمال می‌شود.';
    domainsNote.hidden = false;
  } else if (paused) {
    domainsNote.textContent = 'بلاکر موقتاً خاموش است؛ مدیریت دامنه‌ها آزاد است.';
    domainsNote.hidden = false;
  } else {
    domainsNote.textContent = '';
    domainsNote.hidden = true;
  }

  domainList.replaceChildren();

  if (currentState.domains.length === 0) {
    domainList.append(makeEl('li', 'domain-empty empty-state', 'هنوز دامنه‌ای اضافه نشده است.'));
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const domain of currentState.domains) {
    const item = makeEl('li', 'domain-item');
    const name = makeEl('span', 'domain-name', domain);
    name.dir = 'ltr';

    const removeBtn = makeEl('button', 'btn btn-small btn-danger-ghost', 'حذف');
    removeBtn.type = 'button';
    removeBtn.disabled = !canDelete;
    removeBtn.title = canDelete
      ? `حذف ${domain}`
      : 'حذف دامنه در بازهٔ فعال مجاز نیست و تا پایان بازه ادامه دارد.';
    removeBtn.addEventListener('click', () => {
      void removeDomain(domain);
    });

    item.append(name, removeBtn);
    fragment.append(item);
  }
  domainList.append(fragment);
}

function setupWebsites() {
  domainForm.addEventListener('submit', (event) => {
    void submitDomainForm(event);
  });
  domainInput.addEventListener('input', () => {
    if (!domainError.hidden) showDomainError('');
  });
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

function init() {
  setupTabs();
  setupHold();
  setupPauseDialog();
  setupSchedule();
  setupWebsites();

  resumeBtn.addEventListener('click', () => {
    void resumeNow();
  });

  switchTab('dashboard');
  void refreshState();
  setInterval(() => {
    void refreshState();
  }, POLL_INTERVAL_MS);
}

init();
