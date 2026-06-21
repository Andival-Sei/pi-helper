'use strict';

const enabledInput = document.querySelector('#enabled');
const amdRateElement = document.querySelector('#amdRate');
const usdRateElement = document.querySelector('#usdRate');
const statusElement = document.querySelector('#status');
const refreshButton = document.querySelector('#refresh');

const rubFormatter = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 2,
});

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      if (!response?.ok) {
        reject(new Error(response?.error || 'Unknown extension error'));
        return;
      }

      resolve(response);
    });
  });
}

function formatRate(value) {
  return `${rubFormatter.format(value)} ₽`;
}

function formatUpdatedAt(time) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(time));
}

function renderRates(cache) {
  amdRateElement.textContent = formatRate(cache.rates.AMD);
  usdRateElement.textContent = formatRate(cache.rates.USD);
  statusElement.textContent = `Курс обновлен ${formatUpdatedAt(cache.time)}`;
}

async function loadSettings() {
  const response = await sendRuntimeMessage({
    type: 'PI_HELPER_GET_SETTINGS',
  });

  enabledInput.checked = Boolean(response.settings.enabled);
}

async function loadRates({ forceRefresh = false } = {}) {
  refreshButton.disabled = true;
  statusElement.textContent = forceRefresh ? 'Обновляю курс...' : 'Загрузка курса...';

  try {
    const response = await sendRuntimeMessage({
      type: 'PI_HELPER_GET_RATES',
      forceRefresh,
    });
    renderRates(response.cache);
  } catch (error) {
    statusElement.textContent = `Не удалось загрузить курс: ${error.message}`;
  } finally {
    refreshButton.disabled = false;
  }
}

async function saveEnabled(enabled) {
  enabledInput.disabled = true;

  try {
    await sendRuntimeMessage({
      type: 'PI_HELPER_SET_SETTINGS',
      settings: {
        enabled,
      },
    });
    statusElement.textContent = enabled ? 'Конвертация включена' : 'Конвертация выключена';
  } catch (error) {
    enabledInput.checked = !enabled;
    statusElement.textContent = `Не удалось сохранить: ${error.message}`;
  } finally {
    enabledInput.disabled = false;
  }
}

enabledInput.addEventListener('change', () => {
  saveEnabled(enabledInput.checked);
});

refreshButton.addEventListener('click', () => {
  loadRates({ forceRefresh: true });
});

async function init() {
  await loadSettings();
  await loadRates();
}

init();
