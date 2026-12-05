/* ZedAddons shared settings window — version 1.0.2 */
'use strict';

const speedInput = document.getElementById('speed');
const speedValue = document.getElementById('speed-value');
const shortcutValue = document.getElementById('shortcut-value');
const captureButton = document.getElementById('capture-shortcut');
const shortcutHint = document.getElementById('shortcut-hint');
const saveStatus = document.getElementById('save-status');
const statusNode = document.getElementById('status');
const closeButton = document.getElementById('close');
const refreshStatusButton = document.getElementById('refresh-status');
const featureToggles = Array.from(document.querySelectorAll('[data-setting-key]'));

let capturing = false;
let currentShortcut = 'Shift+W';
let captureKeys = [];
let captureDown = new Set();
let pendingSaveTimer = 0;
let lastSentSpeed = null;

function normalizeSpeed(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 2;
  return Number(Math.min(5, Math.max(1, Math.round(n * 20) / 20)).toFixed(2));
}

function formatSpeed(value) {
  return String(normalizeSpeed(value));
}

function setSaveStatus(text, kind) {
  saveStatus.textContent = text;
  if (kind) saveStatus.dataset.kind = kind;
  else delete saveStatus.dataset.kind;
}

function showSpeed(value) {
  const speed = normalizeSpeed(value);
  speedInput.value = String(speed);
  speedValue.value = formatSpeed(speed) + 'x';
  speedValue.textContent = formatSpeed(speed) + 'x';
  return speed;
}

function send(data) {
  try {
    return octoPanel.postMessage(data).catch((error) => {
      setSaveStatus('Нет связи с основным плагином', 'error');
      throw error;
    });
  } catch (error) {
    setSaveStatus('Нет связи с основным плагином', 'error');
    return Promise.reject(error);
  }
}

function applySettings(data) {
  if (!data || typeof data !== 'object') return;
  if (data.speed !== undefined) {
    const current = showSpeed(data.speed);
    lastSentSpeed = current;
  }
  if (typeof data.shortcut === 'string') {
    currentShortcut = data.shortcut;
    shortcutValue.textContent = currentShortcut;
  }
  if (data.settings && typeof data.settings === 'object') {
    for (const toggle of featureToggles) {
      const key = toggle.dataset.settingKey;
      toggle.checked = data.settings[key] !== false;
    }
  }
  if (data.type === 'init') setSaveStatus('Настройки загружены', 'ok');
  if (data.pageStatus) showPageStatus(data.pageStatus);
}

function showPageStatus(status) {
  if (!status || typeof status !== 'object') {
    statusNode.textContent = 'Нет ответа от страницы TikTok.';
    return;
  }
  if (!status.installed) {
    statusNode.textContent = 'Контроллер не подключён. ' + (status.reason || 'Откройте страницу TikTok и перезагрузите её.');
    return;
  }
  statusNode.textContent = [
    'Контроллер подключён',
    'Видео на странице: ' + Number(status.videoCount || 0),
    'Воспроизводится: ' + Number(status.playingVideos || 0),
    'Удержание: ' + (status.active ? 'да' : 'нет'),
    'Последний статус: ' + String(status.lastResult || '—'),
    'Пробел: ' + String(status.lastSpaceEvent || 'ещё не зафиксирован'),
    'Событий пробела: ' + Number(status.spaceEventCount || 0),
    'Восстановлено пауз: ' + Number(status.spaceRecoveryCount || 0),
    'Заблокировано video.pause(): ' + Number(status.pauseBlockedCount || 0)
  ].join('\n');
}

function canonicalKey(event) {
  const code = String(event.code || '');
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
  if (code === 'ControlLeft' || code === 'ControlRight') return 'Ctrl';
  if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
  if (code === 'MetaLeft' || code === 'MetaRight') return 'Meta';
  if (code === 'Space') return 'Space';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(-1);
  if (code && code !== 'Unidentified') return code;

  const key = String(event.key || '');
  if (key === ' ') return 'Space';
  if (/^[a-z]$/i.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  const aliases = { Control: 'Ctrl', Escape: 'Escape', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight' };
  return aliases[key] || key;
}

function consumeCaptureEvent(event) {
  event.preventDefault();
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
}

function cancelCapture() {
  capturing = false;
  captureKeys = [];
  captureDown.clear();
  captureButton.textContent = 'Изменить';
  shortcutHint.textContent = 'Изменение сочетания отменено.';
}

function finishCapture() {
  if (!captureKeys.length) return;
  const combo = captureKeys.join('+');
  capturing = false;
  captureDown.clear();
  captureButton.textContent = 'Изменить';
  shortcutHint.textContent = 'Сохранено. Удерживайте выбранные клавиши; отпускание любой из них остановит ускорение.';
  currentShortcut = combo;
  shortcutValue.textContent = combo;
  setSaveStatus('Сохраняем клавиши…');
  send({ type: 'set-shortcut', shortcut: combo }).catch(() => {});
}

function captureKeydown(event) {
  if (!capturing) return;
  consumeCaptureEvent(event);
  const key = canonicalKey(event);
  if (!key) return;
  if (key === 'Escape') {
    cancelCapture();
    return;
  }
  if (key === 'Space') {
    shortcutHint.textContent = 'Пробел использовать нельзя — выберите другую клавишу.';
    return;
  }
  if (event.repeat || captureDown.has(key)) return;
  if (!captureKeys.includes(key) && captureKeys.length >= 5) {
    shortcutHint.textContent = 'Можно назначить не более пяти клавиш. Отпустите уже выбранные клавиши для сохранения.';
    return;
  }
  captureDown.add(key);
  if (!captureKeys.includes(key)) captureKeys.push(key);
  shortcutHint.textContent = 'Нажато: ' + captureKeys.join(' + ') + '. Отпустите все клавиши, чтобы сохранить.';
}

function captureKeyup(event) {
  if (!capturing) return;
  consumeCaptureEvent(event);
  const key = canonicalKey(event);
  if (key) captureDown.delete(key);
  if (captureKeys.length && captureDown.size === 0) finishCapture();
}


for (const toggle of featureToggles) {
  toggle.addEventListener('change', () => {
    const key = toggle.dataset.settingKey;
    const enabled = toggle.checked;
    const previousValue = !enabled;
    setSaveStatus('Сохраняем настройку…');
    send({ type: 'set-feature', key, enabled }).catch(() => {
      toggle.checked = previousValue;
    });
  });
}

speedInput.addEventListener('input', () => {
  showSpeed(speedInput.value);
  setSaveStatus('Отпустите ползунок для сохранения…');
});
speedInput.addEventListener('change', () => {
  const value = showSpeed(speedInput.value);
  if (value === lastSentSpeed) return;
  lastSentSpeed = value;
  setSaveStatus('Сохраняем скорость…');
  send({ type: 'set-speed', speed: value }).catch(() => { lastSentSpeed = null; });
});

captureButton.addEventListener('click', () => {
  capturing = true;
  captureButton.textContent = 'Ожидание…';
  captureKeys = [];
  captureDown.clear();
  shortcutHint.textContent = 'Нажмите одну клавишу или несколько одновременно. Пробел запрещён. Отпустите все выбранные клавиши для сохранения. Escape — отмена.';
});
window.addEventListener('keydown', captureKeydown, true);
window.addEventListener('keyup', captureKeyup, true);

refreshStatusButton.addEventListener('click', () => {
  statusNode.textContent = 'Запрашиваем состояние…';
  send({ type: 'request-settings' }).catch(() => {});
});

closeButton.addEventListener('click', () => {
  try { octoPanel.window.close(); } catch (_) {}
});

octoPanel.onMessage((data) => {
  if (!data || typeof data !== 'object') return;
  if (data.type === 'init' || data.type === 'saved') applySettings(data);
  if (data.type === 'status') showPageStatus(data.pageStatus);
  if (data.type === 'saved') setSaveStatus('Настройки сохранены', 'ok');
  if (data.type === 'error') {
    applySettings(data);
    setSaveStatus(data.message || 'Ошибка сохранения настройки', 'error');
  }
});

showSpeed(2);
send({ type: 'ready' }).catch(() => {});
