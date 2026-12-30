// Homepage interactions: live New Year countdown, tool search/filters,
// and the small Password Generator preview in the hero showcase.
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  /* Countdown to the next New Year, in the visitor's timezone. */
  const pad = (n) => String(n).padStart(2, '0');
  function tickCountdown() {
    const now = new Date();
    let year = now.getFullYear() + 1;
    let target = new Date(year, 0, 1, 0, 0, 0, 0);
    if (now >= target) {
      year += 1;
      target = new Date(year, 0, 1, 0, 0, 0, 0);
    }
    let diff = Math.max(0, target.getTime() - now.getTime());
    const days = Math.floor(diff / 86400000);
    diff -= days * 86400000;
    const hours = Math.floor(diff / 3600000);
    diff -= hours * 3600000;
    const minutes = Math.floor(diff / 60000);
    diff -= minutes * 60000;
    const seconds = Math.floor(diff / 1000);
    const vals = { days: pad(days), hours: pad(hours), minutes: pad(minutes), seconds: pad(seconds) };
    for (const [key, value] of Object.entries(vals)) {
      $$(`[data-ny-${key}]`).forEach((el) => { el.textContent = value; });
    }
    $$('[data-ny-year]').forEach((el) => { el.textContent = String(year); });
  }
  tickCountdown();
  setInterval(tickCountdown, 1000);

  /* Search and category filters. */
  const tools = $$('.tool');
  const searchInput = $('[data-tool-search]');
  const filterBtns = $$('[data-filter]');
  const emptyState = $('[data-empty]');
  const counters = $$('[data-tool-count]');
  let activeCat = 'all';

  function applyFilters() {
    const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
    let visible = 0;
    tools.forEach((el) => {
      const okCat = activeCat === 'all' || (el.dataset.cat || '').split(/\s+/).includes(activeCat);
      const hay = (el.dataset.search || el.textContent || '').toLowerCase();
      const okQ = !q || hay.includes(q);
      const show = okCat && okQ;
      el.hidden = !show;
      if (show) visible += 1;
    });
    counters.forEach((el) => { el.textContent = pad(visible); });
    if (emptyState) emptyState.hidden = visible > 0;
  }

  if (searchInput) searchInput.addEventListener('input', applyFilters);
  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeCat = btn.dataset.filter || 'all';
      filterBtns.forEach((b) => {
        const on = b === btn;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      applyFilters();
    });
  });

  /* Password Generator preview: copy and regenerate. */
  const genCode = $('.gen-value code');
  const copyBtn = $('.copy-btn');
  const genBtn = $('.gen-btn');
  if (copyBtn && genCode) {
    let resetTimer;
    copyBtn.addEventListener('click', async () => {
      const text = genCode.textContent.trim();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const area = document.createElement('textarea');
          area.value = text;
          area.setAttribute('readonly', '');
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.appendChild(area);
          area.select();
          document.execCommand('copy');
          area.remove();
        }
        copyBtn.textContent = 'Copied';
      } catch {
        copyBtn.textContent = 'Select';
      }
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    });
  }
  if (genBtn && genCode) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';
    genBtn.addEventListener('click', () => {
      const bytes = new Uint32Array(20);
      if (window.crypto && window.crypto.getRandomValues) {
        window.crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 4294967296);
      }
      genCode.textContent = Array.from(bytes, (n) => chars[n % chars.length]).join('');
    });
  }

  /* Keyboard shortcuts: "/" focuses search, Escape clears it. */
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (e.key === '/' && !typing && searchInput) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
    if (e.key === 'Escape' && document.activeElement === searchInput && searchInput.value) {
      searchInput.value = '';
      applyFilters();
    }
  });
})();
