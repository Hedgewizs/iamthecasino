/* No analytics or ad tag is requested until this origin has explicit consent. */
(function () {
  'use strict';
  const ads = document.currentScript.dataset.ads === 'true';
  const measurement = 'G-HFRQ2Q21MV';
  const storageKey = 'iatc-consent-v2'; // Do not inherit choices from the old non-gating banner.
  function read() {
    try { return localStorage.getItem(storageKey); } catch (_) { return null; }
  }
  let choice = read();
  let started = false;
  window.gtag = function () {
    if (choice === 'accepted' && started) window.dataLayer.push(arguments);
  };
  function load(url, anonymous) {
    const tag = document.createElement('script');
    tag.async = true;
    if (anonymous) tag.crossOrigin = 'anonymous';
    tag.src = url;
    document.head.append(tag);
  }
  function start() {
    if (choice !== 'accepted' || started) return;
    started = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag('js', new Date());
    window.gtag('config', measurement);
    load('https://www.googletagmanager.com/gtag/js?id=' + measurement, false);
    if (ads) load('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-2871648321226549', true);
  }
  function init() {
    const banner = document.getElementById('cookie-banner');
    if (!banner) return;
    const settings = document.getElementById('cookie-settings');
    function toggle(show) { banner.hidden = !show; }
    function choose(value) {
      const wasRunning = started;
      choice = value;
      try { localStorage.setItem(storageKey, value); } catch (_) {
        // If persistence is unavailable, a reload fails closed.
      }
      toggle(false);
      if (value === 'declined' && wasRunning) {
        window['ga-disable-' + measurement] = true;
        // Existing third-party code cannot be unloaded; reload without either tag.
        location.reload();
      } else {
        start();
        settings.focus();
      }
    }
    settings.addEventListener('click', function () { toggle(true); document.getElementById('cookie-accept').focus(); });
    document.getElementById('cookie-accept').addEventListener('click', function () { choose('accepted'); });
    document.getElementById('cookie-decline').addEventListener('click', function () { choose('declined'); });
    toggle(choice !== 'accepted' && choice !== 'declined');
    start();
  }
  window.addEventListener('storage', function (event) {
    if ((event.key === storageKey || event.key === null) && read() !== choice) {
      choice = read();
      if (choice !== 'accepted') window['ga-disable-' + measurement] = true;
      location.reload();
    }
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
