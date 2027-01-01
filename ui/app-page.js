const platformTabs = document.querySelectorAll(".platform-tab");
const platformIndicator = document.querySelector(".platform-indicator");

function activatePlatform(name, tab) {
  const tabs = Array.from(platformTabs);
  const index = tabs.indexOf(tab);
  if (index === -1) return;

  platformIndicator.style.transform = `translateX(calc(${index} * (100% + 0.35rem)))`;
  platformTabs.forEach((t) => {
    const active = t === tab;
    t.classList.toggle("active", active);
    t.setAttribute("aria-selected", String(active));
    t.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll(".platform-panel").forEach((panel) => {
    panel.hidden = panel.id !== `panel-${name}`;
  });
}

platformTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    activatePlatform(tab.dataset.tab, tab);
  });
});

document.querySelectorAll('a[href="#linux"]').forEach((link) => {
  link.addEventListener("click", () => {
    const linuxTab = document.querySelector('.platform-tab[data-tab="linux"]');
    if (linuxTab) activatePlatform("linux", linuxTab);
  });
});

document.querySelectorAll(".copy-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const text = btn.getAttribute("data-copy");
    if (text) {
      navigator.clipboard.writeText(text).catch(() => {});
    }

    if (btn.dataset.animating) return;
    btn.dataset.animating = "1";

    const originalContent = btn.innerHTML;

    btn.innerHTML = `
      <span class="copy-icon-wrapper">
        <span class="copy-icon-original fade">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"
            viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2"></rect>
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"></path>
          </svg>
        </span>

        <span class="copy-icon-check">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"
            viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
            class="checkmark">
            <polyline points="20,6 9,17 4,12"></polyline>
          </svg>
        </span>
      </span>

      <span>Copied!</span>
    `;

    setTimeout(() => {
      btn.innerHTML = originalContent;
      delete btn.dataset.animating;
    }, 2000);
  });
});
