// Live countdown to the next New Year shown at the top of the homepage during
// the New Year season. It removes itself once New Year has passed in the
// visitor's local timezone.
(() => {
  const days = document.getElementById("home-ny-days");
  const hours = document.getElementById("home-ny-hours");
  const minutes = document.getElementById("home-ny-minutes");
  const seconds = document.getElementById("home-ny-seconds");
  const card = document.querySelector(".ny-home-card");

  if (!days && !hours && !minutes && !seconds) return;

  const pad = (value) => String(value).padStart(2, "0");
  let timerId = null;

  function removeCard() {
    if (card) card.remove();
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function render() {
    const now = new Date();
    const inSeason = now.getMonth() === 11 && now.getDate() >= 20;
    const target = new Date(now.getFullYear() + 1, 0, 1, 0, 0, 0, 0);

    if (!inSeason || now >= target) {
      removeCard();
      return;
    }

    if (card) card.hidden = false;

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

  timerId = setInterval(render, 1000);
  render();
})();
