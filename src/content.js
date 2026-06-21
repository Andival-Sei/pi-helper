'use strict';

(() => {
  const SCRIPT_PREFIX = '[PI Helper]';
  const MAX_TEXT_LENGTH = 140;
  const BADGE_MIN_FONT_SIZE = 11;
  const BADGE_MAX_FONT_SIZE = 16;
  const BADGE_LARGE_TEXT_SIZE = 14;
  const LARGE_TEXT_THRESHOLD = 28;
  const BADGE_CLASS = 'pi-helper-rub-badge';
  const SKIP_SELECTOR = [
    'script',
    'style',
    'noscript',
    'textarea',
    'input',
    'select',
    'option',
    'code',
    'pre',
    '[contenteditable="true"]',
    `.${BADGE_CLASS}`,
  ].join(',');

  const rubFormatter = new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 0,
  });

  const processedTextNodes = new Map();
  const pendingTextNodes = new WeakSet();
  let settings = {
    enabled: true,
  };
  let ratesPromise = null;
  let observer = null;
  let scanTimer = null;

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

  function parseAmount(raw) {
    let value = String(raw)
      .replace(/\u00a0/g, ' ')
      .replace(/[^\d.,\s]/g, '')
      .trim();

    if (!value) return NaN;

    value = value.replace(/\s+/g, '');

    const commaCount = (value.match(/,/g) || []).length;
    const dotCount = (value.match(/\./g) || []).length;
    const lastComma = value.lastIndexOf(',');
    const lastDot = value.lastIndexOf('.');
    const decimalSeparator = lastComma > lastDot ? ',' : '.';
    const lastSeparator = Math.max(lastComma, lastDot);
    const fraction = lastSeparator >= 0 ? value.slice(lastSeparator + 1) : '';
    const hasDecimalPart =
      lastSeparator >= 0 &&
      fraction.length > 0 &&
      fraction.length <= 2 &&
      (decimalSeparator === ',' ? commaCount === 1 : dotCount === 1);

    if (hasDecimalPart) {
      const integerPart = value
        .slice(0, lastSeparator)
        .replace(/[.,]/g, '');
      return Number(`${integerPart}.${fraction}`);
    }

    return Number(value.replace(/[.,]/g, ''));
  }

  function formatRub(value) {
    return `≈ ${rubFormatter.format(value)} ₽`;
  }

  function loadRates() {
    if (ratesPromise) return ratesPromise;

    ratesPromise = sendRuntimeMessage({
      type: 'PI_HELPER_GET_RATES',
    })
      .then((response) => response.cache.rates)
      .catch((error) => {
        ratesPromise = null;
        throw error;
      });

    return ratesPromise;
  }

  function getPriceFromText(text) {
    const normalized = text
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const currencyPatterns = [
      {
        currency: 'USD',
        patterns: [
          /\$\s*([\d][\d\s.,]*)/,
          /([\d][\d\s.,]*)\s*(?:\$|USD|US\$|доллар(?:ов|а)?|долл\.?)/i,
        ],
      },
      {
        currency: 'AMD',
        patterns: [
          /֏\s*([\d][\d\s.,]*)/,
          /([\d][\d\s.,]*)\s*(?:֏|AMD|դրամ(?:ներ)?|драм(?:ов|а)?)/i,
        ],
      },
    ];

    for (const { currency, patterns } of currencyPatterns) {
      for (const pattern of patterns) {
        const match = normalized.match(pattern);
        if (!match) continue;

        const amount = parseAmount(match[1]);
        if (!Number.isFinite(amount) || amount <= 0) continue;

        return {
          amount,
          currency,
        };
      }
    }

    return null;
  }

  function shouldSkipTextNode(node) {
    const element = node.parentElement;
    if (!element) return true;
    if (processedTextNodes.has(node) || pendingTextNodes.has(node)) return true;
    if (element.closest(SKIP_SELECTOR)) return true;

    const text = node.nodeValue.trim();
    if (!text || text.length > MAX_TEXT_LENGTH) return true;

    return false;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function getBadgeFontSize(element) {
    const sourceFontSize = Number.parseFloat(getComputedStyle(element).fontSize);
    if (!Number.isFinite(sourceFontSize)) return 13;

    if (sourceFontSize >= LARGE_TEXT_THRESHOLD) {
      return BADGE_LARGE_TEXT_SIZE;
    }

    return clamp(sourceFontSize, BADGE_MIN_FONT_SIZE, BADGE_MAX_FONT_SIZE);
  }

  function findOverflowContainer(element) {
    let current = element.parentElement;
    let depth = 0;

    while (current && depth < 5) {
      const styles = getComputedStyle(current);
      const overflow = `${styles.overflow} ${styles.overflowX}`;
      const clipsContent = /hidden|clip|auto|scroll/.test(overflow);

      if (current.clientWidth > 0 && clipsContent) {
        return current;
      }

      current = current.parentElement;
      depth += 1;
    }

    return element.parentElement;
  }

  function shrinkBadgeIfNeeded(badge) {
    const container = findOverflowContainer(badge);
    if (!container || container.clientWidth <= 0) return;

    let fontSize = Number.parseFloat(badge.style.fontSize);

    while (
      Number.isFinite(fontSize) &&
      fontSize > BADGE_MIN_FONT_SIZE &&
      container.scrollWidth > container.clientWidth + 1
    ) {
      fontSize -= 1;
      badge.style.fontSize = `${fontSize}px`;
    }
  }

  function createRubBadge(rubValue, sourceElement) {
    const rubBadge = document.createElement('span');
    rubBadge.className = BADGE_CLASS;
    rubBadge.textContent = ` ${formatRub(rubValue)}`;
    rubBadge.title = formatRub(rubValue);
    rubBadge.style.fontSize = `${getBadgeFontSize(sourceElement)}px`;
    return rubBadge;
  }

  async function convertTextNode(node, price) {
    pendingTextNodes.add(node);

    try {
      const rates = await loadRates();
      const rubValue = price.amount * rates[price.currency];
      if (!Number.isFinite(rubValue)) return;
      if (!settings.enabled || !node.parentElement || processedTextNodes.has(node)) return;

      const badge = createRubBadge(rubValue, node.parentElement);
      node.after(badge);
      requestAnimationFrame(() => shrinkBadgeIfNeeded(badge));
      processedTextNodes.set(node, badge);
    } catch (error) {
      console.warn(`${SCRIPT_PREFIX} Не удалось загрузить курсы:`, error);
    } finally {
      pendingTextNodes.delete(node);
    }
  }

  function addRubPrices(root = document.body) {
    if (!settings.enabled || !root) return;

    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          if (shouldSkipTextNode(node)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      },
    );

    const textNodes = [];
    while (walker.nextNode()) {
      textNodes.push(walker.currentNode);
    }

    for (const node of textNodes) {
      const price = getPriceFromText(node.nodeValue);
      if (!price) continue;

      convertTextNode(node, price);
    }
  }

  function removeRubPrices() {
    for (const badge of processedTextNodes.values()) {
      badge.remove();
    }

    processedTextNodes.clear();
  }

  function scheduleScan(root = document.body) {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => addRubPrices(root), 150);
  }

  function observePage() {
    observer = new MutationObserver((mutations) => {
      if (!settings.enabled) return;

      const shouldScan = mutations.some((mutation) => {
        if (mutation.type === 'characterData') return true;

        return [...mutation.addedNodes].some((node) => {
          if (node.nodeType === Node.TEXT_NODE) return true;
          if (node.nodeType !== Node.ELEMENT_NODE) return false;
          return !node.matches?.(SKIP_SELECTOR);
        });
      });

      if (shouldScan) scheduleScan();
    });

    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  async function loadSettings() {
    const response = await sendRuntimeMessage({
      type: 'PI_HELPER_GET_SETTINGS',
    });

    settings = response.settings;
  }

  async function init() {
    try {
      await loadSettings();
    } catch (error) {
      console.warn(`${SCRIPT_PREFIX} Не удалось загрузить настройки:`, error);
    }

    addRubPrices();
    observePage();
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== 'PI_HELPER_SETTINGS_CHANGED') return false;

    settings = {
      ...settings,
      ...message.settings,
    };

    if (settings.enabled) {
      addRubPrices();
    } else {
      removeRubPrices();
    }

    return false;
  });

  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
