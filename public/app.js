import { setUpImport, showImportIfActive } from './import.js';
import {
  DEFAULT_MODE, cookieFor, decideKey, describeShortcut, readMode,
} from './quicksave.js';
import { assessPassphrase } from './strength.js';

const $ = (selector) => document.querySelector(selector);
const standardEmotions = [...document.querySelectorAll('#emotion-options input')].map((input) => input.value);
const state = {
  journals: [],
  selectedJournal: null,
  journal: null,
  entries: [],
  selectedDate: localDate(),
  editingId: null,
  draggingId: null,
  lockoutTimer: null,
  autoLockTimer: null,
  autoLockMinutes: 15,
  lastServerActivityAt: Date.now(),
  autoLockLocking: false,
  welcomeStep: 1,
  welcomeSkipped: false,
  weakReasons: [],
};
const RESET_CONFIRMATION = 'DELETE ALL JOURNALS';
let toastTimer;
let lastActivityPing = 0;

function localDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatDate(date, options = {}) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: options.short ? undefined : 'long',
    year: 'numeric', month: 'long', day: 'numeric',
  }).format(new Date(`${date}T12:00:00`));
}

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function updateAutoLockCountdown() {
  const element = $('#auto-lock-countdown');
  if (!state.journal) {
    element.classList.add('hidden');
    return;
  }
  const remaining = state.lastServerActivityAt
    + state.autoLockMinutes * 60_000
    - Date.now();
  element.classList.remove('hidden');
  element.classList.toggle('urgent', remaining <= 60_000);
  if (remaining <= 0) {
    element.textContent = 'Auto-lock now';
    if (!state.autoLockLocking) {
      state.autoLockLocking = true;
      lockJournal('unlock');
    }
  } else {
    element.textContent = `Auto-lock in ${formatCountdown(remaining)}`;
  }
}

function stopAutoLockTimer() {
  clearInterval(state.autoLockTimer);
  state.autoLockTimer = null;
  $('#auto-lock-countdown').classList.add('hidden');
}

function startAutoLockTimer() {
  stopAutoLockTimer();
  if (!state.journal) return;
  state.autoLockLocking = false;
  state.lastServerActivityAt = Date.now();
  updateAutoLockCountdown();
  state.autoLockTimer = setInterval(updateAutoLockCountdown, 1000);
}

function touchAutoLock() {
  if (!state.journal) return;
  state.lastServerActivityAt = Date.now();
  updateAutoLockCountdown();
}

function reportActivity() {
  if (!state.journal) return;
  const now = Date.now();
  if (now - lastActivityPing < 5_000) return;
  lastActivityPing = now;
  touchAutoLock();
  api('/api/activity', { method: 'POST' }).catch(() => {});
}

function toast(message) {
  clearTimeout(toastTimer);
  $('#toast').textContent = message;
  $('#toast').classList.remove('hidden');
  toastTimer = setTimeout(() => $('#toast').classList.add('hidden'), 2800);
}

function stopLockoutTimer() {
  clearInterval(state.lockoutTimer);
  state.lockoutTimer = null;
}

function setLockedHeader() {
  stopAutoLockTimer();
  state.autoLockLocking = false;
  $('#lock-status').classList.remove('open');
  $('#lock-status').lastChild.textContent = ' Locked';
  $('#active-journal-name').classList.add('hidden');
  $('#switch-journal-button').classList.add('hidden');
  $('#lock-button').classList.add('hidden');
}

function setUnlockedHeader(journal) {
  $('#lock-status').classList.add('open');
  $('#lock-status').lastChild.textContent = ' Unlocked';
  $('#active-journal-name').textContent = journal.name;
  $('#active-journal-name').classList.remove('hidden');
  $('#switch-journal-button').classList.remove('hidden');
  $('#lock-button').classList.remove('hidden');
  $('#auto-lock-countdown').classList.remove('hidden');
}

async function api(path, { redirect = true, ...options } = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { ...options, headers, credentials: 'same-origin' });
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    const error = Object.assign(
      new Error(body?.error || 'The request could not be completed.'),
      { status: response.status, body },
    );
    if (response.status === 401 && redirect) await showChooser();
    throw error;
  }
  const isUnlock = /^\/api\/journals\/[0-9a-f-]{36}\/unlock$/.test(path);
  if (state.journal
    && path !== '/api/lock'
    && path !== '/api/bootstrap'
    && path !== '/api/journals'
    && path !== '/api/passphrase-suggestion'
    && path !== '/api/secret-key/prepare'
    && !isUnlock) {
    touchAutoLock();
  }
  return body;
}

function hidePassphraseNotice() {
  state.weakReasons = [];
  $('#weak-passphrase-notice').classList.add('hidden');
}

// Checks a passphrase the person just used, to advise them once the journal is open.
function rememberStrength(passphrase) {
  state.weakReasons = assessPassphrase(passphrase).reasons;
}

function showPassphraseNotice() {
  $('#weak-passphrase-reasons').textContent = state.weakReasons.join(' ');
  $('#weak-passphrase-notice').classList.toggle('hidden', state.weakReasons.length === 0);
}

// Live advice and the word generator under a "new passphrase" field. Never blocks.
function setUpPassphraseHelp(prefix, inputSelector, dialogSelector) {
  const input = $(inputSelector);
  const warning = $(`#${prefix}-passphrase-warning`);
  const box = $(`#${prefix}-suggestion`);
  const output = $(`#${prefix}-suggestion-text`);
  const advise = () => {
    const { weak, reasons } = assessPassphrase(input.value);
    const show = weak && input.value.length >= 12;
    warning.textContent = show ? `Easy to guess. ${reasons.join(' ')} You can still use it.` : '';
    warning.classList.toggle('hidden', !show);
  };
  const clear = () => {
    output.textContent = '';
    box.classList.add('hidden');
    warning.classList.add('hidden');
  };
  input.addEventListener('input', advise);
  $(dialogSelector).addEventListener('close', clear);
  $(`#${prefix}-suggest`).addEventListener('click', async () => {
    try {
      const { passphrase } = await api('/api/passphrase-suggestion', { redirect: false });
      output.textContent = passphrase;
      box.classList.remove('hidden');
    } catch (error) {
      toast(error.message);
    }
  });
  $(`#${prefix}-suggestion-use`).addEventListener('click', () => {
    input.value = output.textContent;
    advise();
    input.closest('form').querySelector(`${inputSelector} ~ input[type="password"]`)?.focus();
  });
}

function closeOpenDialogs() {
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
}

async function showChooser() {
  stopLockoutTimer();
  state.journal = null;
  state.entries = [];
  state.editingId = null;
  setLockedHeader();
  hidePassphraseNotice();
  closeOpenDialogs();
  $('#auth-view').classList.add('hidden');
  $('#journal-view').classList.add('hidden');
  $('#import-view').classList.add('hidden');
  const loaded = await loadJournals();
  // A failed load also leaves the list empty, so it must not look like a first launch.
  if (loaded && !state.journals.length && !state.welcomeSkipped) {
    showWelcome(1);
    return;
  }
  $('#welcome-view').classList.add('hidden');
  $('#chooser-view').classList.remove('hidden');
}

function showWelcome(step) {
  state.welcomeStep = step;
  $('#chooser-view').classList.add('hidden');
  $('#welcome-view').classList.remove('hidden');
  $('#welcome-view').setAttribute('aria-labelledby', `welcome-title-${step}`);
  $('#welcome-progress').textContent = `STEP ${step} OF 3`;
  for (const panel of document.querySelectorAll('.welcome-step')) {
    panel.classList.toggle('hidden', Number(panel.dataset.step) !== step);
  }
  $('#welcome-back').classList.toggle('hidden', step === 1);
  $('#welcome-next').classList.toggle('hidden', step === 3);
  $(`#welcome-title-${step}`).focus();
}

async function loadJournals() {
  try {
    const { journals } = await api('/api/journals');
    state.journals = journals;
    renderJournals();
    return true;
  } catch (error) {
    state.journals = [];
    renderJournals();
    toast(error.message);
    return false;
  }
}

function renderJournals() {
  const list = $('#journal-list');
  list.replaceChildren();
  $('#journals-empty').classList.toggle('hidden', state.journals.length > 0);
  $('#reset-app-button').classList.toggle('hidden', state.journals.length === 0);
  for (const journal of state.journals) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'journal-card card';
    const name = document.createElement('span');
    name.className = 'journal-name';
    name.textContent = journal.name;
    const status = document.createElement('span');
    status.className = 'journal-status';
    const remaining = journal.lockedUntil ? journal.lockedUntil - Date.now() : 0;
    status.textContent = remaining > 0
      ? `Temporarily locked for ${Math.ceil(remaining / 1000)}s`
      : 'Locked · Click to unlock';
    if (remaining > 0) status.classList.add('locked-out');
    card.append(name, status);
    card.addEventListener('click', () => showUnlock(journal));
    list.append(card);
  }
}

function showUnlock(journal) {
  stopLockoutTimer();
  hidePassphraseNotice();
  state.selectedJournal = journal;
  setLockedHeader();
  $('#welcome-view').classList.add('hidden');
  $('#chooser-view').classList.add('hidden');
  $('#journal-view').classList.add('hidden');
  $('#auth-view').classList.remove('hidden');
  $('#auth-title').textContent = `Unlock ${journal.name}`;
  $('#auth-description').textContent = `Enter the passphrase for “${journal.name}”. It is never stored or recoverable.`;
  $('#auth-form').reset();
  $('#auth-secret-key-block').classList.add('hidden');
  $('#auth-error').textContent = '';
  $('#auth-submit').disabled = false;
  $('#passphrase').focus();
  const remaining = journal.lockedUntil ? journal.lockedUntil - Date.now() : 0;
  if (remaining > 0) startLockoutCountdown(journal.lockedUntil);
}

function startLockoutCountdown(until) {
  stopLockoutTimer();
  const update = () => {
    const remaining = until - Date.now();
    if (remaining <= 0) {
      stopLockoutTimer();
      $('#auth-submit').disabled = false;
      $('#auth-error').textContent = 'You can try again now.';
      if (state.selectedJournal) state.selectedJournal.lockedUntil = null;
      return;
    }
    $('#auth-submit').disabled = true;
    $('#auth-error').textContent = `Too many incorrect passphrases. Try again in ${Math.ceil(remaining / 1000)}s.`;
  };
  update();
  state.lockoutTimer = setInterval(update, 1000);
}

async function enterJournal(journal) {
  stopLockoutTimer();
  state.journal = journal;
  state.selectedJournal = journal;
  state.entries = [];
  state.editingId = null;
  state.autoLockMinutes = Number(journal.autoLockMinutes) || 15;
  lastActivityPing = Date.now();
  closeOpenDialogs();
  $('#welcome-view').classList.add('hidden');
  $('#chooser-view').classList.add('hidden');
  $('#auth-view').classList.add('hidden');
  $('#journal-view').classList.remove('hidden');
  showPassphraseNotice();
  setUnlockedHeader(journal);
  startAutoLockTimer();
  resetEditor();
  await loadEntries();
}

function resetEditor() {
  state.editingId = null;
  $('#entry-form').reset();
  $('#entry-date').value = state.selectedDate;
  $('#editor-title').textContent = 'New entry';
  $('#save-button').textContent = 'Save entry';
  $('#cancel-edit').classList.add('hidden');
  $('#entry-error').textContent = '';
}

async function loadEntries() {
  const { entries } = await api('/api/entries');
  state.entries = entries;
  $('#entry-date-picker').value = state.selectedDate;
  renderDays();
  renderEntries();
}

function renderDays() {
  const counts = new Map();
  for (const entry of state.entries) counts.set(entry.date, (counts.get(entry.date) || 0) + 1);
  const days = [...counts.keys()].sort().reverse();
  $('#day-list').replaceChildren();
  for (const date of days) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `day-button${date === state.selectedDate ? ' active' : ''}`;
    const label = document.createElement('span');
    label.textContent = formatDate(date, { short: true });
    const count = document.createElement('span');
    count.className = 'day-count';
    count.textContent = String(counts.get(date));
    button.append(label, count);
    button.addEventListener('click', () => selectDate(date));
    $('#day-list').append(button);
  }
}

function renderEntries() {
  const entries = state.entries.filter((entry) => entry.date === state.selectedDate);
  $('#selected-day-title').textContent = state.selectedDate === localDate() ? 'Today' : formatDate(state.selectedDate);
  $('#entry-count').textContent = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}${state.selectedDate === localDate() ? ` · ${formatDate(state.selectedDate)}` : ''}`;
  const list = $('#entry-list');
  list.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No entries for this day. A blank page is a good place to begin.';
    list.append(empty);
    return;
  }
  entries.forEach((entry, index) => {
    list.append(dropZone(index, entries));
    list.append(entryCard(entry, index, entries));
  });
  list.append(dropZone(entries.length, entries));
}

function dropZone(index, dayEntries) {
  const zone = document.createElement('div');
  zone.className = 'drop-zone';
  zone.textContent = 'Drop here';
  zone.addEventListener('dragover', (event) => {
    if (!state.draggingId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    zone.classList.add('drop-target');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('drop-target'));
  zone.addEventListener('drop', async (event) => {
    event.preventDefault();
    zone.classList.remove('drop-target');
    const sourceId = state.draggingId || event.dataTransfer.getData('text/plain');
    const ids = dayEntries.map((item) => item.id);
    const from = ids.indexOf(sourceId);
    if (from < 0) return;
    ids.splice(from, 1);
    const insertionIndex = from < index ? index - 1 : index;
    ids.splice(insertionIndex, 0, sourceId);
    state.draggingId = null;
    await saveOrder(dayEntries[0].date, ids);
  });
  return zone;
}

function entryCard(entry, index, dayEntries) {
  const card = document.createElement('article');
  card.className = 'entry card';
  card.draggable = true;
  const meta = document.createElement('div');
  meta.className = 'entry-meta';
  const time = document.createElement('span');
  time.textContent = `${entry.time ? `${entry.time} · ` : ''}Written ${new Date(entry.createdAt).toLocaleString()}`;
  const edited = document.createElement('span');
  if (entry.updatedAt !== entry.createdAt) edited.textContent = 'Edited';
  meta.append(time, edited);
  const text = document.createElement('p');
  text.className = 'entry-text';
  text.textContent = entry.text;
  const emotions = document.createElement('div');
  emotions.className = 'emotions';
  for (const value of entry.emotions) {
    const tag = document.createElement('span');
    tag.className = 'emotion';
    tag.textContent = value;
    emotions.append(tag);
  }
  card.append(meta, text, emotions);
  if (entry.location) {
    const location = document.createElement('p');
    location.className = 'location';
    location.textContent = `📍 ${entry.location}`;
    card.append(location);
  }
  const actions = document.createElement('div');
  actions.className = 'entry-actions';
  const moveUp = document.createElement('button');
  moveUp.type = 'button';
  moveUp.className = 'button ghost order-button';
  moveUp.textContent = '↑';
  moveUp.title = 'Move entry up';
  moveUp.setAttribute('aria-label', 'Move entry up');
  moveUp.disabled = index === 0;
  moveUp.addEventListener('click', () => moveEntry(entry, -1, dayEntries));
  const moveDown = document.createElement('button');
  moveDown.type = 'button';
  moveDown.className = 'button ghost order-button';
  moveDown.textContent = '↓';
  moveDown.title = 'Move entry down';
  moveDown.setAttribute('aria-label', 'Move entry down');
  moveDown.disabled = index === dayEntries.length - 1;
  moveDown.addEventListener('click', () => moveEntry(entry, 1, dayEntries));
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'button secondary';
  edit.textContent = 'Edit';
  edit.addEventListener('click', () => editEntry(entry));
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'button danger';
  remove.textContent = 'Delete';
  remove.addEventListener('click', () => deleteEntry(entry));
  actions.append(moveUp, moveDown, edit, remove);
  card.append(actions);

  card.addEventListener('dragstart', (event) => {
    state.draggingId = entry.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', entry.id);
    card.classList.add('dragging');
    $('#entry-list').classList.add('dragging-active');
  });
  card.addEventListener('dragend', () => {
    state.draggingId = null;
    card.classList.remove('dragging');
    $('#entry-list').classList.remove('dragging-active');
    for (const element of document.querySelectorAll('.drop-target')) {
      element.classList.remove('drop-target');
    }
  });
  return card;
}

async function saveOrder(date, ids) {
  try {
    await api('/api/entries/order', { method: 'PUT', body: JSON.stringify({ date, ids }) });
    await loadEntries();
    toast('Entry order saved');
  } catch (error) {
    toast(error.message);
  }
}

async function moveEntry(entry, direction, dayEntries) {
  const ids = dayEntries.map((item) => item.id);
  const index = ids.indexOf(entry.id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= ids.length) return;
  [ids[index], ids[target]] = [ids[target], ids[index]];
  await saveOrder(entry.date, ids);
}

function selectDate(date) {
  state.selectedDate = date;
  $('#entry-date-picker').value = date;
  resetEditor();
  renderDays();
  renderEntries();
}

function editEntry(entry) {
  state.editingId = entry.id;
  $('#entry-date').value = entry.date;
  $('#entry-time').value = entry.time || '';
  $('#entry-text').value = entry.text;
  $('#entry-location').value = entry.location;
  for (const input of document.querySelectorAll('#emotion-options input')) {
    input.checked = entry.emotions.includes(input.value);
  }
  $('#custom-emotions').value = entry.emotions.filter((value) => !standardEmotions.includes(value)).join(', ');
  $('#editor-title').textContent = 'Edit entry';
  $('#save-button').textContent = 'Save changes';
  $('#cancel-edit').classList.remove('hidden');
  $('#editor-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function deleteEntry(entry) {
  if (!window.confirm(`Delete this entry from ${formatDate(entry.date)}? This cannot be undone.`)) return;
  try {
    await api(`/api/entries/${entry.id}`, { method: 'DELETE' });
    if (state.editingId === entry.id) resetEditor();
    await loadEntries();
    toast('Entry deleted');
  } catch (error) {
    $('#entry-error').textContent = error.message;
  }
}

function updatePolicyWarning(select, warning) {
  warning.classList.toggle('hidden', select.value !== 'delete');
}

async function lockJournal(target) {
  const selected = state.journal;
  try {
    await api('/api/lock', { method: 'POST', redirect: false });
  } catch {
    // Locking is best-effort; the server invalidates the session either way.
  }
  state.journal = null;
  state.entries = [];
  closeOpenDialogs();
  setLockedHeader();
  hidePassphraseNotice();
  if (target === 'chooser') {
    await showChooser();
  } else if (selected) {
    await showUnlock(selected);
  } else {
    await showChooser();
  }
}

$('#auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.selectedJournal) return;
  $('#auth-error').textContent = '';
  $('#auth-submit').disabled = true;
  try {
    const { journal } = await api(`/api/journals/${state.selectedJournal.id}/unlock`, {
      method: 'POST',
      body: JSON.stringify({
        passphrase: $('#passphrase').value,
        secretKey: $('#auth-secret-key').value.trim() || undefined,
      }),
      redirect: false,
    });
    rememberStrength($('#passphrase').value);
    await enterJournal(journal);
  } catch (error) {
    if (error.status === 410) {
      await showChooser();
      toast(error.message);
    } else if (error.status === 429) {
      const seconds = error.body?.retryAfterSeconds || 30;
      const until = Date.now() + seconds * 1000;
      if (state.selectedJournal) state.selectedJournal.lockedUntil = until;
      startLockoutCountdown(until);
    } else if (error.status === 401) {
      const remaining = error.body?.remainingAttempts;
      $('#auth-error').textContent = remaining === undefined
        ? error.message
        : `${error.message} ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before lockout.`;
      $('#auth-submit').disabled = false;
    } else {
      if (error.body?.code?.startsWith('secret-key-')) {
        $('#auth-secret-key-block').classList.remove('hidden');
        $('#auth-secret-key').focus();
      }
      $('#auth-error').textContent = error.message;
      $('#auth-submit').disabled = false;
    }
  }
});

$('#entry-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const selected = [...document.querySelectorAll('#emotion-options input:checked')].map((input) => input.value);
  const custom = $('#custom-emotions').value.split(',').map((value) => value.trim()).filter(Boolean);
  const payload = {
    date: $('#entry-date').value,
    time: $('#entry-time').value,
    text: $('#entry-text').value,
    emotions: [...new Set([...selected, ...custom])],
    location: $('#entry-location').value,
  };
  $('#entry-error').textContent = '';
  $('#save-button').disabled = true;
  try {
    await api(state.editingId ? `/api/entries/${state.editingId}` : '/api/entries', {
      method: state.editingId ? 'PUT' : 'POST', body: JSON.stringify(payload),
    });
    state.selectedDate = payload.date;
    resetEditor();
    await loadEntries();
    toast('Entry saved');
  } catch (error) {
    $('#entry-error').textContent = error.message;
  } finally {
    $('#save-button').disabled = false;
  }
});

// Quick save: the shortcut is one choice per device, kept in a cookie like the theme.
const onMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
let quickSaveMode = readMode(document.cookie) ?? DEFAULT_MODE;
{
  const select = $('#quick-save-select');
  const modifier = select.querySelector('option[value="modifier"]');
  modifier.textContent = describeShortcut('modifier', onMac).label;
  const show = () => {
    const { hint } = describeShortcut(quickSaveMode, onMac);
    select.value = quickSaveMode;
    $('#quick-save-description').textContent = hint;
    $('#quick-save-hint').textContent = `${hint} Change this in Settings.`;
  };
  show();
  // Writing the cookie again on each visit renews its expiry date.
  if (readMode(document.cookie)) document.cookie = cookieFor(quickSaveMode);
  select.addEventListener('change', () => {
    quickSaveMode = readMode(cookieFor(select.value)) ?? DEFAULT_MODE;
    document.cookie = cookieFor(quickSaveMode);
    show();
  });
}
$('#entry-form').addEventListener('keydown', (event) => {
  const action = decideKey(event, event.target.tagName, quickSaveMode);
  if (action === 'native') return;
  event.preventDefault();
  if (action === 'save' && !$('#save-button').disabled) $('#entry-form').requestSubmit();
});

$('#today-button').addEventListener('click', () => selectDate(localDate()));
$('#entry-date-picker').addEventListener('change', (event) => {
  if (event.target.value) selectDate(event.target.value);
});
$('#cancel-edit').addEventListener('click', resetEditor);
$('#auth-back').addEventListener('click', showChooser);
$('#switch-journal-button').addEventListener('click', () => lockJournal('chooser'));
$('#lock-button').addEventListener('click', () => lockJournal('unlock'));
function openCreateDialog() {
  $('#create-journal-form').reset();
  $('#new-auto-lock').value = '15';
  $('#new-max-failures').value = '10';
  $('#new-failure-action').value = 'lockout';
  $('#new-policy-warning').classList.add('hidden');
  $('#create-journal-error').textContent = '';
  $('#create-journal-dialog').showModal();
  $('#new-journal-name').focus();
}
$('#new-journal-button').addEventListener('click', openCreateDialog);
setUpPassphraseHelp('create', '#new-journal-passphrase', '#create-journal-dialog');
setUpPassphraseHelp('change', '#new-passphrase', '#passphrase-dialog');
$('#weak-passphrase-dismiss').addEventListener('click', hidePassphraseNotice);
$('#welcome-create').addEventListener('click', openCreateDialog);
$('#welcome-next').addEventListener('click', () => showWelcome(state.welcomeStep + 1));
$('#welcome-back').addEventListener('click', () => showWelcome(state.welcomeStep - 1));
$('#welcome-skip').addEventListener('click', () => {
  state.welcomeSkipped = true;
  $('#welcome-view').classList.add('hidden');
  $('#chooser-view').classList.remove('hidden');
  $('#new-journal-button').focus();
});

function showResetStep(step) {
  $('#reset-step-1').classList.toggle('hidden', step !== 1);
  $('#reset-step-2').classList.toggle('hidden', step !== 2);
  $('#reset-dialog').setAttribute('aria-labelledby', step === 1 ? 'reset-title' : 'reset-confirm-title');
  $('#reset-confirmation').value = '';
  $('#reset-submit').disabled = true;
  $('#reset-error').textContent = '';
}

$('#reset-app-button').addEventListener('click', () => {
  $('#reset-form').reset();
  $('#reset-continue').disabled = true;
  showResetStep(1);
  $('#reset-journal-list').replaceChildren(...state.journals.map((journal) => {
    const item = document.createElement('li');
    item.textContent = journal.name;
    return item;
  }));
  const count = state.journals.length;
  $('#reset-summary').textContent = `${count} journal${count === 1 ? '' : 's'} and every entry will be erased now. This cannot be undone.`;
  $('#reset-dialog').showModal();
  $('#reset-dialog').scrollTop = 0;
});
$('#reset-understand').addEventListener('change', () => {
  $('#reset-continue').disabled = !$('#reset-understand').checked;
});
$('#reset-continue').addEventListener('click', () => {
  if (!$('#reset-understand').checked) return;
  showResetStep(2);
  $('#reset-confirmation').focus();
});
$('#reset-back').addEventListener('click', () => showResetStep(1));
for (const button of document.querySelectorAll('.reset-cancel')) {
  button.addEventListener('click', () => $('#reset-dialog').close());
}
$('#reset-confirmation').addEventListener('input', () => {
  $('#reset-submit').disabled = $('#reset-confirmation').value !== RESET_CONFIRMATION;
});
$('#reset-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const confirmation = $('#reset-confirmation').value;
  if (!$('#reset-understand').checked || confirmation !== RESET_CONFIRMATION) return;
  $('#reset-submit').disabled = true;
  $('#reset-error').textContent = '';
  try {
    await api('/api/reset', {
      method: 'POST', body: JSON.stringify({ confirmation }), redirect: false,
    });
    state.journal = null;
    state.selectedJournal = null;
    state.welcomeSkipped = false;
    await showChooser();
    toast('All journals erased');
  } catch (error) {
    $('#reset-error').textContent = error.message;
    $('#reset-submit').disabled = false;
  }
});
$('#create-journal-cancel').addEventListener('click', () => $('#create-journal-dialog').close());
$('#new-failure-action').addEventListener('change', () => {
  updatePolicyWarning($('#new-failure-action'), $('#new-policy-warning'));
});
async function createJournal(extra = {}) {
  const passphrase = $('#new-journal-passphrase').value;
  const { journal } = await api('/api/journals', {
    method: 'POST',
    body: JSON.stringify({
      name: $('#new-journal-name').value,
      passphrase,
      autoLockMinutes: Number($('#new-auto-lock').value),
      maxFailures: Number($('#new-max-failures').value),
      failureAction: $('#new-failure-action').value,
      ...extra,
    }),
  });
  closeOpenDialogs();
  rememberStrength(passphrase);
  await enterJournal(journal);
  toast('Journal created');
}

$('#create-journal-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#create-journal-error').textContent = '';
  if ($('#new-journal-passphrase').value !== $('#confirm-new-journal-passphrase').value) {
    $('#create-journal-error').textContent = 'The passphrases do not match.';
    return;
  }
  $('#create-journal-submit').disabled = true;
  try {
    if ($('#new-secret-key').checked) {
      await openSecretKeyDialog({
        journalName: $('#new-journal-name').value.trim(),
        askPassphrase: false,
        onConfirm: createJournal,
      });
    } else {
      await createJournal();
    }
  } catch (error) {
    $('#create-journal-error').textContent = error.message;
  } finally {
    $('#create-journal-submit').disabled = false;
  }
});

// The secret key is shown once. Nothing changes until it is saved and typed back.
let secretKeySetup = null;

async function openSecretKeyDialog({ journalName, askPassphrase, onConfirm }) {
  const { ticket, code } = await api('/api/secret-key/prepare', { method: 'POST' });
  secretKeySetup = { ticket, code, journalName, onConfirm, saved: false };
  $('#secret-key-form').reset();
  $('#secret-key-code').textContent = code;
  $('#secret-key-error').textContent = '';
  $('#secret-key-submit').disabled = true;
  $('#secret-key-passphrase-block').classList.toggle('hidden', !askPassphrase);
  $('#secret-key-passphrase').required = askPassphrase;
  $('#secret-key-dialog').showModal();
  $('#secret-key-dialog').scrollTop = 0;
  $('#secret-key-save').focus();
}

function recoveryKit({ journalName, code }) {
  return [
    'Secret Sauce recovery kit',
    '',
    `Journal: ${journalName}`,
    `Created: ${localDate()}`,
    `Secret key: ${code}`,
    '',
    'You need BOTH this key and your passphrase to open this journal on another',
    'computer or from a backup. The key is not inside your backups. Neither the key',
    'nor the passphrase can be recovered.',
    '',
    'Keep this somewhere safe and apart from your backups: print it, or store it in',
    'a password manager. Do not write your passphrase on the same sheet.',
    '',
    'On a new computer: install Secret Sauce, import your backup, unlock the journal',
    'with your passphrase, and enter this key when asked.',
    '',
  ].join('\n');
}

function updateSecretKeySubmit() {
  $('#secret-key-submit').disabled = !(secretKeySetup?.saved
    && $('#secret-key-confirm').value.trim().length >= 4);
}

$('#secret-key-save').addEventListener('click', () => {
  if (!secretKeySetup) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([recoveryKit(secretKeySetup)], { type: 'text/plain' }));
  const safeName = secretKeySetup.journalName.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40) || 'journal';
  link.download = `secret-sauce-recovery-kit-${safeName}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  secretKeySetup.saved = true;
  updateSecretKeySubmit();
});
$('#secret-key-confirm').addEventListener('input', updateSecretKeySubmit);
$('#secret-key-cancel').addEventListener('click', () => $('#secret-key-dialog').close());
$('#secret-key-dialog').addEventListener('close', () => {
  secretKeySetup = null;
  $('#secret-key-code').textContent = '';
  $('#secret-key-form').reset();
});
$('#secret-key-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const setup = secretKeySetup;
  if (!setup?.saved) return;
  $('#secret-key-error').textContent = '';
  $('#secret-key-submit').disabled = true;
  try {
    await setup.onConfirm({
      secretKeyTicket: setup.ticket,
      secretKeyConfirmation: $('#secret-key-confirm').value,
    });
  } catch (error) {
    $('#secret-key-error').textContent = error.message;
    updateSecretKeySubmit();
  }
});

function showSecretKeyStatus({ enabled, remembered }) {
  const forget = $('#secret-key-forget');
  forget.textContent = 'Forget on this computer';
  delete forget.dataset.confirming;
  $('#secret-key-add').classList.toggle('hidden', enabled);
  $('#secret-key-off').classList.toggle('hidden', !enabled);
  forget.classList.toggle('hidden', !(enabled && remembered));
  $('#secret-key-status').textContent = !enabled
    ? 'Off. This journal opens with its passphrase alone.'
    : remembered
      ? 'On. This computer remembers the key. Another computer or a backup needs your recovery kit.'
      : 'On. This computer does not remember the key: you will need your recovery kit at the next unlock.';
}

async function refreshSecretKeyStatus() {
  $('#secret-key-status').textContent = '';
  for (const id of ['#secret-key-add', '#secret-key-off', '#secret-key-forget']) $(id).classList.add('hidden');
  try {
    showSecretKeyStatus(await api('/api/secret-key'));
  } catch (error) {
    $('#secret-key-status').textContent = error.message;
  }
}

$('#secret-key-add').addEventListener('click', async () => {
  if (!state.journal) return;
  $('#settings-dialog').close();
  try {
    await openSecretKeyDialog({
      journalName: state.journal.name,
      askPassphrase: true,
      onConfirm: async (fields) => {
        const passphrase = $('#secret-key-passphrase').value;
        const status = await api('/api/secret-key/enable', {
          method: 'POST', body: JSON.stringify({ passphrase, ...fields }),
        });
        $('#secret-key-dialog').close();
        toast(status.remembered
          ? 'Secret key turned on'
          : 'Secret key on, but this computer could not remember it');
      },
    });
  } catch (error) {
    toast(error.message);
  }
});
$('#secret-key-off').addEventListener('click', () => {
  $('#settings-dialog').close();
  $('#secret-key-off-form').reset();
  $('#secret-key-off-error').textContent = '';
  $('#secret-key-off-dialog').showModal();
  $('#secret-key-off-passphrase').focus();
});
$('#secret-key-off-cancel').addEventListener('click', () => $('#secret-key-off-dialog').close());
$('#secret-key-off-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#secret-key-off-error').textContent = '';
  $('#secret-key-off-submit').disabled = true;
  try {
    await api('/api/secret-key/disable', {
      method: 'POST',
      body: JSON.stringify({ passphrase: $('#secret-key-off-passphrase').value }),
    });
    $('#secret-key-off-dialog').close();
    $('#secret-key-off-form').reset();
    toast('Secret key turned off');
  } catch (error) {
    $('#secret-key-off-error').textContent = error.message;
  } finally {
    $('#secret-key-off-submit').disabled = false;
  }
});
// Forgetting can lock someone out, so it takes a second click.
$('#secret-key-forget').addEventListener('click', async () => {
  const button = $('#secret-key-forget');
  if (!button.dataset.confirming) {
    button.dataset.confirming = 'yes';
    button.textContent = 'I have my recovery kit: forget it';
    return;
  }
  try {
    showSecretKeyStatus(await api('/api/secret-key/forget', { method: 'POST' }));
  } catch (error) {
    $('#secret-key-status').textContent = error.message;
  }
});

// Settings is always reachable. Preferences belong to this computer; the journal's
// own settings appear only while a journal is open.
$('#settings-button').addEventListener('click', () => {
  const open = Boolean(state.journal);
  $('#journal-settings-sections').classList.toggle('hidden', !open);
  $('#settings-locked-actions').classList.toggle('hidden', open);
  if (open) {
    $('#settings-form').reset();
    $('#settings-name').value = state.journal.name;
    $('#settings-auto-lock').value = String(state.journal.autoLockMinutes);
    $('#settings-max-failures').value = String(state.journal.policy.maxFailures);
    $('#settings-failure-action').value = state.journal.policy.action;
    updatePolicyWarning($('#settings-failure-action'), $('#settings-policy-warning'));
    $('#settings-error').textContent = '';
    refreshSecretKeyStatus();
  }
  $('#settings-dialog').showModal();
  $('#settings-dialog').scrollTop = 0;
});
$('#settings-close').addEventListener('click', () => $('#settings-dialog').close());
$('#settings-done').addEventListener('click', () => $('#settings-dialog').close());
$('#settings-lock-now').addEventListener('click', () => {
  $('#settings-dialog').close();
  lockJournal('unlock');
});
$('#settings-failure-action').addEventListener('change', () => {
  updatePolicyWarning($('#settings-failure-action'), $('#settings-policy-warning'));
});
$('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.journal) return;
  $('#settings-error').textContent = '';
  try {
    const { journal } = await api(`/api/journals/${state.journal.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: $('#settings-name').value,
        autoLockMinutes: Number($('#settings-auto-lock').value),
        maxFailures: Number($('#settings-max-failures').value),
        failureAction: $('#settings-failure-action').value,
      }),
    });
    state.journal = journal;
    state.selectedJournal = journal;
    state.autoLockMinutes = Number(journal.autoLockMinutes) || 15;
    state.lastServerActivityAt = Date.now();
    setUnlockedHeader(journal);
    updateAutoLockCountdown();
    $('#settings-dialog').close();
    toast('Journal settings saved');
  } catch (error) {
    $('#settings-error').textContent = error.message;
  }
});
$('#open-change-passphrase').addEventListener('click', () => {
  $('#settings-dialog').close();
  $('#passphrase-form').reset();
  $('#passphrase-error').textContent = '';
  $('#passphrase-dialog').showModal();
  $('#current-passphrase').focus();
});
$('#passphrase-cancel').addEventListener('click', () => $('#passphrase-dialog').close());
$('#passphrase-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const currentPassphrase = $('#current-passphrase').value;
  const newPassphrase = $('#new-passphrase').value;
  $('#passphrase-error').textContent = '';
  if (newPassphrase !== $('#confirm-new-passphrase').value) {
    $('#passphrase-error').textContent = 'The new passphrases do not match.';
    return;
  }
  $('#passphrase-submit').disabled = true;
  try {
    await api('/api/change-passphrase', {
      method: 'POST', body: JSON.stringify({ currentPassphrase, newPassphrase }),
    });
    $('#passphrase-dialog').close();
    $('#passphrase-form').reset();
    rememberStrength(newPassphrase);
    showPassphraseNotice();
    toast('Passphrase changed');
  } catch (error) {
    $('#passphrase-error').textContent = error.message;
  } finally {
    $('#passphrase-submit').disabled = false;
  }
});
$('#open-delete-journal').addEventListener('click', () => {
  if (!state.journal) return;
  $('#settings-dialog').close();
  $('#delete-journal-form').reset();
  $('#delete-journal-name').textContent = state.journal.name;
  $('#delete-journal-error').textContent = '';
  $('#delete-journal-dialog').showModal();
  $('#delete-passphrase').focus();
});
$('#cancel-delete-journal').addEventListener('click', () => $('#delete-journal-dialog').close());
$('#delete-journal-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.journal) return;
  const journal = state.journal;
  $('#delete-journal-error').textContent = '';
  $('#confirm-delete-journal').disabled = true;
  try {
    await api(`/api/journals/${journal.id}`, {
      method: 'DELETE',
      body: JSON.stringify({
        passphrase: $('#delete-passphrase').value,
        confirmationName: $('#delete-confirmation').value,
      }),
    });
    $('#delete-journal-dialog').close();
    state.journal = null;
    await showChooser();
    toast('Journal deleted');
  } catch (error) {
    $('#delete-journal-error').textContent = error.message;
  } finally {
    $('#confirm-delete-journal').disabled = false;
  }
});
if (window.secretSauceDesktop) {
  $('#desktop-transfer').classList.remove('hidden');

  $('#welcome-import').classList.remove('hidden');
  $('#reset-export').classList.remove('hidden');

  const exportBackup = async () => {
    try {
      const result = await window.secretSauceDesktop.exportBackup();
      if (result?.archivePath) toast('Encrypted backup created');
    } catch (error) {
      toast(error.message);
    }
  };
  $('#export-backup-button').addEventListener('click', exportBackup);
  $('#reset-export').addEventListener('click', exportBackup);

  const importBackup = async () => {
    try {
      const result = await window.secretSauceDesktop.importBackup();
      if (result?.started) await showImportIfActive();
    } catch (error) {
      toast(error.message);
    }
  };
  $('#import-backup-button').addEventListener('click', importBackup);
  $('#welcome-import').addEventListener('click', importBackup);
}

for (const eventName of ['pointerdown', 'keydown', 'scroll', 'touchstart']) {
  window.addEventListener(eventName, reportActivity, { passive: true });
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) reportActivity();
});
window.addEventListener('pagehide', () => {
  if (state.journal) navigator.sendBeacon('/api/lock');
});

setUpImport({
  api,
  showChooser,
  hideOtherViews() {
    stopLockoutTimer();
    state.journal = null;
    state.entries = [];
    setLockedHeader();
    hidePassphraseNotice();
    closeOpenDialogs();
    for (const id of ['#welcome-view', '#chooser-view', '#auth-view', '#journal-view']) {
      $(id).classList.add('hidden');
    }
  },
});

(async () => {
  try {
    if (await showImportIfActive()) return;
    const { journal } = await api('/api/bootstrap');
    if (journal) await enterJournal(journal);
    else await showChooser();
  } catch (error) {
    await showChooser();
    toast(error.message);
  }
})();

document.addEventListener('click', (event) => {
  const button = event.target.closest?.('.info-button');
  if (!button) return;
  const panel = document.getElementById(button.getAttribute('aria-controls'));
  if (!panel) return;
  const open = panel.classList.toggle('hidden') === false;
  button.setAttribute('aria-expanded', String(open));
});
