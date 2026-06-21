'use strict';

const API_URL = 'https://open.er-api.com/v6/latest/RUB';
const CACHE_KEY = 'piHelperRatesCache';
const SETTINGS_KEY = 'piHelperSettings';
const CACHE_TTL = 6 * 60 * 60 * 1000;

const DEFAULT_SETTINGS = {
  enabled: true,
};

async function readStorage(keys) {
  return chrome.storage.local.get(keys);
}

async function writeStorage(values) {
  return chrome.storage.local.set(values);
}

async function getSettings() {
  const stored = await readStorage(SETTINGS_KEY);
  return {
    ...DEFAULT_SETTINGS,
    ...(stored[SETTINGS_KEY] || {}),
  };
}

async function setSettings(settings) {
  const nextSettings = {
    ...DEFAULT_SETTINGS,
    ...settings,
  };

  await writeStorage({
    [SETTINGS_KEY]: nextSettings,
  });

  return nextSettings;
}

async function getCachedRates() {
  const stored = await readStorage(CACHE_KEY);
  const cached = stored[CACHE_KEY];
  if (!cached?.rates || !cached?.time) return null;

  const isFresh = Date.now() - cached.time < CACHE_TTL;
  if (!isFresh) return null;

  return cached;
}

async function saveRates(rates) {
  const cache = {
    time: Date.now(),
    rates,
  };

  await writeStorage({
    [CACHE_KEY]: cache,
  });

  return cache;
}

async function fetchRates() {
  const response = await fetch(API_URL, {
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new Error(`Rates API returned ${response.status}`);
  }

  const data = await response.json();

  if (!data?.rates?.AMD || !data?.rates?.USD) {
    throw new Error('Rates API response does not include AMD/USD');
  }

  return saveRates({
    AMD: 1 / data.rates.AMD,
    USD: 1 / data.rates.USD,
  });
}

async function getRates({ forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const cached = await getCachedRates();
    if (cached) return cached;
  }

  return fetchRates();
}

async function notifyTabsSettingsChanged(settings) {
  const tabs = await chrome.tabs.query({});

  await Promise.allSettled(
    tabs.map((tab) => {
      if (!tab.id || !tab.url?.startsWith('http')) return null;
      return chrome.tabs.sendMessage(tab.id, {
        type: 'PI_HELPER_SETTINGS_CHANGED',
        settings,
      });
    }),
  );
}

chrome.runtime.onInstalled.addListener(async () => {
  const settings = await getSettings();
  await setSettings(settings);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message?.type) return false;

  if (message.type === 'PI_HELPER_GET_RATES') {
    getRates({ forceRefresh: Boolean(message.forceRefresh) })
      .then((cache) => sendResponse({ ok: true, cache }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === 'PI_HELPER_GET_SETTINGS') {
    getSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === 'PI_HELPER_SET_SETTINGS') {
    setSettings(message.settings || {})
      .then(async (settings) => {
        await notifyTabsSettingsChanged(settings);
        sendResponse({ ok: true, settings });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});
