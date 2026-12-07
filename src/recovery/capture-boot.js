// Classic script deliberately runs even when file:// blocks JavaScript modules.
// Keep the chooser button disabled until the module has installed its handlers.
(function () {
  const button = document.getElementById('capture');
  const status = document.getElementById('status');
  const support = document.getElementById('usb-support');
  const help = document.getElementById('startup-help');
  const fail = (message) => {
    document.getElementById('capture-results').hidden = false;
    document.getElementById('connect-options').hidden = false;
    button.disabled = true;
    status.textContent = message;
    status.className = 'error';
  };
  if (window.location.protocol === 'file:') {
    help.hidden = false;
    support.textContent =
      'This page was opened directly from disk. Serve the BetaSync folder on localhost to load its JavaScript modules.';
    fail('Capture has not started: open this page through localhost, not a file:// address.');
    return;
  }
  status.textContent = 'Loading USB capture…';
  import('./capture-app.js').catch((error) => {
    fail(
      `USB capture could not load: ${error.message}. Reload after fixing the script or module-loading error.`,
    );
    support.textContent =
      'The capture script failed before it could connect. No USB command was sent.';
  });
})();
