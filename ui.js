// Shared UI helpers: theme (light / dark / system) and SVG icons from icons.svg.
(function () {
  const STORAGE_KEY = 'fical-theme';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const root = document.documentElement;
  const systemDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function savedTheme() {
    try {
      const value = localStorage.getItem(STORAGE_KEY);
      return value === 'light' || value === 'dark' ? value : null;
    } catch {
      return null;
    }
  }

  function getTheme() {
    return savedTheme() || (systemDark && systemDark.matches ? 'dark' : 'light');
  }

  function icon(name, className) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', className ? `icon ${className}` : 'icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `icons.svg?v=1.8.9#${name}`);
    svg.appendChild(use);
    return svg;
  }

  function updateToggles() {
    const theme = getTheme();
    const next = theme === 'dark' ? 'light' : 'dark';
    document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
      button.replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
      button.setAttribute('aria-label', `Switch to ${next} theme`);
      button.title = `Switch to ${next} theme`;
    });
  }

  function applyTheme() {
    const saved = savedTheme();
    if (saved) {
      root.dataset.theme = saved;
    } else {
      delete root.dataset.theme;
    }
    updateToggles();
    window.dispatchEvent(new CustomEvent('fical-themechange', { detail: { theme: getTheme() } }));
  }

  function setTheme(theme) {
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // The theme still applies for this page view.
    }
    root.dataset.theme = theme;
    updateToggles();
    window.dispatchEvent(new CustomEvent('fical-themechange', { detail: { theme } }));
  }

  // Set before first paint so there is no flash of the wrong theme.
  const initial = savedTheme();
  if (initial) {
    root.dataset.theme = initial;
  }

  if (systemDark) {
    systemDark.addEventListener('change', () => {
      if (!savedTheme()) {
        applyTheme();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    updateToggles();
    document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
      button.addEventListener('click', () => setTheme(getTheme() === 'dark' ? 'light' : 'dark'));
    });
  });

  window.FiCalUI = { icon, getTheme, setTheme };
})();
