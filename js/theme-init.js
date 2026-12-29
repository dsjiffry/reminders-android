// Applies the saved theme before first paint (a classic, blocking script in <head>), so there is no flash.
// It is a file of its own, not inline in index.html, so the Content-Security-Policy needs no exception for it.
// Apply the saved theme before first paint to avoid a flash.
(function () {
  try {
    var t = localStorage.getItem('reminders.theme');
    if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
  } catch (e) { /* storage unavailable: follow the system theme */ }
})();
