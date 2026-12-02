// The review screen for an import started from the Mac app. Entry text is only ever
// placed in the page as text, and is removed when the screen closes.
const $ = (selector) => document.querySelector(selector);
const KEEP_ALIVE_MS = 60_000;

let host;
let data = null;
let lastPing = 0;
const choices = new Map(); // journal id -> Map(entry id -> answer)
const reopened = new Set(); // journals "left" that the person wants to compare after all

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children.filter(Boolean));
  return node;
}

function button(label, style, onClick) {
  const node = element('button', { type: 'button', className: `button ${style}`, textContent: label });
  node.addEventListener('click', onClick);
  return node;
}

function field(label, id, type = 'password') {
  const input = element('input', { id, type, autocomplete: 'off', spellcheck: false, maxLength: type === 'password' ? 1024 : 100 });
  return [element('label', { htmlFor: id, textContent: label }), input];
}

const post = (action, body = {}) => host.api(`/api/import/${action}`, {
  method: 'POST', body: JSON.stringify(body), redirect: false,
});

const firstLine = (entry) => {
  const line = entry.text.split('\n')[0];
  return `${entry.date}${entry.time ? ` ${entry.time}` : ''} — ${line.length > 90 ? `${line.slice(0, 90)}…` : line}`;
};

function showError(message) {
  $('#import-error').textContent = message;
}

function answersFor(journalId) {
  if (!choices.has(journalId)) choices.set(journalId, new Map());
  return choices.get(journalId);
}

function ready() {
  return data.journals.every((journal) => {
    if (journal.status === 'new') return true;
    if (journal.left && !reopened.has(journal.id)) return true;
    if (!journal.compared) return false;
    return journal.preview.conflicts.every((conflict) => {
      const answer = answersFor(journal.id).get(conflict.id);
      return answer && (typeof answer === 'string' || answer.combined.text.trim());
    });
  });
}

function updateApply() {
  $('#import-apply').disabled = !ready();
}

function compareForm(journal) {
  const prefix = `import-${journal.id}`;
  const [passLabel, pass] = field('Passphrase for the journal on this computer', `${prefix}-pass`);
  const [keyLabel, key] = field('Secret key for the journal on this computer', `${prefix}-key`, 'text');
  const [backupLabel, backup] = field('Passphrase of the backup copy (leave empty if it is the same)', `${prefix}-backup-pass`);
  const [backupKeyLabel, backupKey] = field('Secret key of the backup copy', `${prefix}-backup-key`, 'text');
  pass.required = true;
  const show = (nodes, visible) => nodes.forEach((node) => node.classList.toggle('hidden', !visible));
  show([keyLabel, key], journal.needsSecretKey);
  show([backupKeyLabel, backupKey], journal.backupNeedsSecretKey);
  const error = element('p', { className: 'error', role: 'alert' });
  const submit = element('button', { type: 'submit', className: 'button primary', textContent: 'Compare' });
  const form = element('form', { className: 'import-compare' },
    passLabel, pass, keyLabel, key, backupLabel, backup, backupKeyLabel, backupKey, error,
    element('div', { className: 'form-actions' }, submit, button('Leave this journal as it is', 'ghost', async () => {
      try {
        data = await post('leave', { journalId: journal.id });
        reopened.delete(journal.id);
        choices.delete(journal.id);
        render();
      } catch (failure) {
        error.textContent = failure.message;
      }
    })));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      data = await post('compare', {
        journalId: journal.id,
        passphrase: pass.value,
        secretKey: key.value.trim() || undefined,
        backupPassphrase: backup.value || undefined,
        backupSecretKey: backupKey.value.trim() || undefined,
      });
      reopened.delete(journal.id);
      choices.delete(journal.id);
      render();
    } catch (failure) {
      const code = failure.body?.code ?? '';
      if (code.startsWith('secret-key')) show([keyLabel, key], true);
      if (code === 'backup-secret-key') show([backupKeyLabel, backupKey], true);
      if (failure.status === 410 || failure.body?.error === 'This import is no longer open.') {
        showError(failure.message);
        return;
      }
      const remaining = failure.body?.remainingAttempts;
      error.textContent = remaining ? `${failure.message} ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.` : failure.message;
      submit.disabled = false;
    }
  });
  return form;
}

function versionColumn(title, entry, newer) {
  return element('div', { className: 'clash-version' },
    element('h4', { textContent: newer ? `${title} (newer)` : title }),
    element('p', { className: 'fine-print muted', textContent: `${entry.date}${entry.time ? ` ${entry.time}` : ''} · edited ${new Date(entry.updatedAt).toLocaleString()}` }),
    element('p', { className: 'clash-text', textContent: entry.text }),
    element('p', { className: 'fine-print muted', textContent: [entry.emotions.join(', '), entry.location].filter(Boolean).join(' · ') }));
}

// A starting point holding both versions, for the person to tidy up.
function combinedStart({ local, incoming }) {
  const newer = incoming.updatedAt > local.updatedAt ? incoming : local;
  return {
    date: newer.date,
    time: newer.time,
    text: local.text === incoming.text ? local.text : `${local.text}\n\n— from the backup —\n\n${incoming.text}`,
    emotions: [...new Set([...local.emotions, ...incoming.emotions])].slice(0, 12),
    location: newer.location,
  };
}

function combinedEditor(journalId, conflict, answer) {
  const prefix = `combine-${journalId}-${conflict.id}`;
  const parts = [
    ['date', 'Date', 'date'], ['time', 'Time', 'time'], ['text', 'Text', 'textarea'],
    ['emotions', 'Emotions (comma-separated)', 'text'], ['location', 'Location', 'text'],
  ];
  const editor = element('div', { className: 'clash-combine' });
  for (const [name, label, type] of parts) {
    const id = `${prefix}-${name}`;
    const input = type === 'textarea'
      ? element('textarea', { id, rows: 8, maxLength: 100000 })
      : element('input', { id, type });
    input.value = name === 'emotions' ? answer.combined.emotions.join(', ') : answer.combined[name];
    input.addEventListener('input', () => {
      answer.combined[name] = name === 'emotions'
        ? input.value.split(',').map((item) => item.trim()).filter(Boolean)
        : input.value;
      updateApply();
    });
    editor.append(element('label', { htmlFor: id, textContent: label }), input);
  }
  return editor;
}

function conflictCard(journal, conflict, index) {
  const answers = answersFor(journal.id);
  const incomingNewer = conflict.incoming.updatedAt > conflict.local.updatedAt;
  const editorSlot = element('div');
  const drawEditor = () => {
    const answer = answers.get(conflict.id);
    editorSlot.replaceChildren(...(answer?.combined ? [combinedEditor(journal.id, conflict, answer)] : []));
  };
  const options = [['local', 'Keep this computer’s'], ['incoming', 'Keep the backup’s'], ['combine', 'Combine into one']]
    .map(([value, label]) => {
      const radio = element('input', { type: 'radio', name: `clash-${journal.id}-${conflict.id}`, value });
      const current = answers.get(conflict.id);
      radio.checked = value === 'combine' ? Boolean(current?.combined) : current === value;
      radio.addEventListener('change', () => {
        answers.set(conflict.id, value === 'combine' ? { combined: combinedStart(conflict) } : value);
        drawEditor();
        updateApply();
      });
      return element('label', { className: 'check-row' }, radio, element('span', { textContent: label }));
    });
  drawEditor();
  return element('fieldset', { className: 'clash' },
    element('legend', { textContent: `Clash ${index + 1} of ${journal.preview.conflicts.length}` }),
    element('div', { className: 'clash-columns' },
      versionColumn('This computer', conflict.local, !incomingNewer),
      versionColumn('Backup', conflict.incoming, incomingNewer)),
    element('div', { className: 'clash-options' }, ...options),
    editorSlot);
}

function comparison(journal) {
  const { preview } = journal;
  const groups = [
    ['add', 'will be added'], ['update', 'will be updated from the backup'],
    ['remove', 'will be removed (deleted in the backup)'],
    ['kept', 'kept: edited after being deleted in the other copy'],
  ].filter(([name]) => preview[name].length).map(([name, label]) => element('details', {},
    element('summary', { textContent: `${preview[name].length} ${label}` }),
    element('ul', {}, ...preview[name].map((entry) => element('li', { textContent: firstLine(entry) })))));
  const total = groups.length + preview.conflicts.length;
  const box = element('div', {},
    element('p', { className: 'muted', textContent: total ? 'Compared. Here is what will happen:' : 'Compared. Nothing differs, so nothing will change.' }),
    ...groups);
  if (preview.conflicts.length) {
    const choose = (pick) => () => {
      for (const conflict of preview.conflicts) answersFor(journal.id).set(conflict.id, pick(conflict));
      render();
    };
    const newer = (c) => (c.incoming.updatedAt > c.local.updatedAt ? 'incoming' : 'local');
    box.append(
      element('h3', { textContent: `${preview.conflicts.length} edited in both places: choose what to keep` }),
      element('div', { className: 'clash-bulk' },
        button('All newer', 'secondary', choose(newer)),
        button('All older', 'secondary', choose((c) => (newer(c) === 'incoming' ? 'local' : 'incoming'))),
        button('All this computer', 'secondary', choose(() => 'local')),
        button('All backup', 'secondary', choose(() => 'incoming'))),
      ...preview.conflicts.map((conflict, index) => conflictCard(journal, conflict, index)));
  }
  return box;
}

function journalCard(journal) {
  const card = element('section', { className: 'card import-journal' }, element('h2', { textContent: journal.name }));
  if (journal.status === 'new') {
    card.append(element('p', { className: 'muted', textContent: 'Only in the backup. It will be added.' }));
    return card;
  }
  if (journal.backupName !== journal.name) {
    card.append(element('p', { className: 'fine-print muted', textContent: `Called “${journal.backupName}” in the backup. The name and settings here are kept.` }));
  }
  if (journal.left && !reopened.has(journal.id)) {
    card.append(element('p', { className: 'muted', textContent: 'Will be left as it is.' }),
      button('Compare it after all', 'secondary', () => { reopened.add(journal.id); render(); }));
  } else if (journal.compared) {
    card.append(comparison(journal));
  } else {
    card.append(element('p', { className: 'muted', textContent: 'On this computer and in the backup. Unlock both copies to compare them.' }), compareForm(journal));
  }
  return card;
}

function render() {
  if (!data?.active) {
    showError('This import is no longer open.');
    $('#import-apply').disabled = true;
    return;
  }
  $('#import-journals').replaceChildren(...data.journals.map(journalCard));
  $('#import-untouched').textContent = data.untouched.length
    ? `Not in the backup, so left untouched: ${data.untouched.join(', ')}.`
    : '';
  updateApply();
}

function clear() {
  data = null;
  choices.clear();
  reopened.clear();
  $('#import-journals').replaceChildren();
  $('#import-result').replaceChildren();
  $('#import-untouched').textContent = '';
  $('#import-title').textContent = 'Review before importing';
  showError('');
}

async function finish() {
  clear();
  $('#import-view').classList.add('hidden');
  await host.showChooser();
}

function showResult({ merged, added, safetyPath }) {
  clear();
  const lines = [
    ...merged.map((m) => `${m.name}: ${m.added} added, ${m.updated} updated, ${m.removed} removed, ${m.resolved} clashes settled, ${m.kept} kept despite a deletion.`),
    ...added.map((name) => `${name}: added.`),
  ];
  $('#import-review').classList.add('hidden');
  $('#import-title').textContent = 'Import finished';
  $('#import-result').replaceChildren(
    element('ul', {}, ...(lines.length ? lines : ['Nothing needed to change.']).map((line) => element('li', { textContent: line }))),
    element('p', { className: 'fine-print muted', textContent: `Your journals as they were before are saved in: ${safetyPath}` }),
    button('Done', 'primary', finish));
}

// Shows the screen if the app has an import open. Returns whether it did.
export async function showImportIfActive() {
  const next = await host.api('/api/import', { redirect: false });
  if (!next.active) return false;
  clear();
  data = next;
  lastPing = Date.now();
  host.hideOtherViews();
  $('#import-review').classList.remove('hidden');
  $('#import-view').classList.remove('hidden');
  render();
  $('#import-title').focus();
  return true;
}

export function setUpImport(options) {
  host = options;
  $('#import-apply').addEventListener('click', async () => {
    if (!ready()) return;
    $('#import-apply').disabled = true;
    showError('');
    const answers = Object.fromEntries(
      [...choices].map(([journalId, map]) => [journalId, Object.fromEntries(map)]),
    );
    try {
      showResult(await post('apply', { choices: answers }));
    } catch (error) {
      showError(error.message);
      updateApply();
    }
  });
  $('#import-cancel').addEventListener('click', async () => {
    try {
      await post('cancel');
    } catch {
      // Already closed by the app; there is nothing left to cancel.
    }
    await finish();
  });
  $('#import-replace').addEventListener('click', async () => {
    try {
      await window.secretSauceDesktop.replaceFromBackup();
    } catch (error) {
      showError(error.message);
    }
  });
  // Reading and typing keep the import open; it closes after long inactivity.
  for (const name of ['pointerdown', 'keydown', 'scroll']) {
    window.addEventListener(name, () => {
      if (!data || Date.now() - lastPing < KEEP_ALIVE_MS) return;
      lastPing = Date.now();
      host.api('/api/import', { redirect: false }).then((next) => {
        if (data && !next.active) showError('This import is no longer open.');
      }).catch(() => {});
    }, { passive: true, capture: true });
  }
}
