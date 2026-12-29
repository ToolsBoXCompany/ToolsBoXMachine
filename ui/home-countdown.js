// Live countdown to the next New Year shown at the top of the homepage.
(() => {
  const days = document.getElementById("home-ny-days");
  const hours = document.getElementById("home-ny-hours");
  const minutes = document.getElementById("home-ny-minutes");
  const seconds = document.getElementById("home-ny-seconds");

  if (!days && !hours && !minutes && !seconds) return;

  const pad = (value) => String(value).padStart(2, "0");

  function render() {
    const now = new Date();
    const target = new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0, 0);
    const totalSeconds = Math.max(0, Math.floor((target - now) / 1000));
    const d = Math.floor(totalSeconds / 86400);
    const h = Math.floor((totalSeconds % 86400) / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;

    if (days) days.textContent = String(d);
    if (hours) hours.textContent = pad(h);
    if (minutes) minutes.textContent = pad(m);
    if (seconds) seconds.textContent = pad(s);
  }

  render();
  setInterval(render, 1000);
})();
