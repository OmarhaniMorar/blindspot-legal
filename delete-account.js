// Blindspot /delete-account: "Delete with a transfer code" form.
// POST {op:'delete_with_code', code} to the `account` Edge Function.
// No inline script (CSP script-src 'self'); the endpoint and the publishable key (public by design)
// come from data attributes that the page build writes. Nothing is stored in the browser.
'use strict';

(function () {
  var root = document.getElementById('code-delete');
  if (!root || typeof window.fetch !== 'function') return;
  // GitHub Pages cannot send frame-ancestors / X-Frame-Options: inside another site's frame the form stays
  // hidden (no clickjacking of the delete button), with a hint to open the page directly.
  if (window.top !== window.self) {
    var framed = document.createElement('p');
    framed.className = 'notice';
    framed.textContent = 'Open this page directly in your browser to use the deletion form.';
    root.appendChild(framed);
    return;
  }

  var ENDPOINT = root.getAttribute('data-endpoint');
  var KEY = root.getAttribute('data-key');
  var CONTACT_ID = 'no-app-and-no-code';
  var ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // the transfer-code alphabet
  var TIMEOUT_MS = 30000;

  var $ = function (id) { return document.getElementById(id); };
  var form = $('code-form');
  var input = $('code');
  var codeError = $('code-error');
  var understand = $('understand');
  var understandError = $('understand-error');
  var confirmStep = $('confirm-step');
  var confirmTitle = $('confirm-title');
  var confirmCode = $('confirm-code');
  var confirmButton = $('confirm-delete');
  var cancelButton = $('confirm-cancel');
  var statusLine = $('status');
  var result = $('result');
  var resultTitle = $('result-title');
  var resultBody = $('result-body');
  var againButton = $('result-again');

  var pending = null; // normalized code waiting for confirmation
  var busy = false;
  var retryTimer = 0;

  form.hidden = false;

  function normalize(raw) {
    var c = String(raw).toUpperCase().replace(/[\s\-_.]/g, '');
    if (c.length !== 16) return null;
    for (var i = 0; i < c.length; i++) if (ALPHABET.indexOf(c.charAt(i)) < 0) return null;
    return c;
  }
  function format(c) { return c.match(/.{4}/g).join('-'); }

  function setError(field, box, text) {
    if (text) {
      box.textContent = text;
      box.hidden = false;
      field.setAttribute('aria-invalid', 'true');
    } else {
      box.textContent = '';
      box.hidden = true;
      field.removeAttribute('aria-invalid');
    }
  }

  function show(step) {
    form.hidden = step !== 'form';
    confirmStep.hidden = step !== 'confirm';
    result.hidden = step !== 'result';
  }

  // parts: strings and {href, text} links, rendered with DOM nodes (never innerHTML)
  function fill(el, parts) {
    el.textContent = '';
    parts.forEach(function (p) {
      if (typeof p === 'string') {
        el.appendChild(document.createTextNode(p));
      } else {
        var a = document.createElement('a');
        a.href = p.href;
        a.textContent = p.text;
        el.appendChild(a);
      }
    });
  }

  var contactLink = { href: '#' + CONTACT_ID, text: 'No app and no code?' };

  function showResult(kind, title, parts, again) {
    statusLine.textContent = '';
    result.className = 'panel ' + (kind === 'ok' ? 'result-ok' : 'result-error');
    resultTitle.textContent = title;
    fill(resultBody, parts);
    againButton.hidden = !again;
    againButton.disabled = false;
    againButton.textContent = 'Try again';
    show('result');
    resultTitle.focus();
  }

  function waitText(seconds) {
    if (seconds < 90) return seconds + ' seconds';
    var minutes = Math.ceil(seconds / 60);
    if (minutes < 90) return 'about ' + minutes + ' minutes';
    var hours = Math.round(minutes / 60);
    return 'about ' + hours + (hours === 1 ? ' hour' : ' hours');
  }

  function clockAt(seconds) {
    try {
      return new Date(Date.now() + seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return '';
    }
  }

  function retryAfter(res, body) {
    var s = body && Number(body.retry_after_s);
    if (!(s > 0)) s = Number(res.headers.get('Retry-After')); // readable only if the function exposes it
    return s > 0 ? Math.min(Math.ceil(s), 7 * 24 * 3600) : 0;
  }

  function handle(res, body) {
    var error = body && typeof body.error === 'string' ? body.error : '';
    if (res.status === 200 && body && body.deleted === true) {
      input.value = '';
      understand.checked = false;
      showResult('ok', 'Your account has been deleted', [
        'The Blindspot account and its data have been deleted. This cannot be undone. ',
        'If Blindspot is still installed on a phone, Pass & Play keeps working there without an account.',
      ], false);
      return;
    }
    if (res.status === 400 && error === 'invalid_code') {
      showResult('error', 'This code does not work', [
        'The code is wrong, expired (codes last 24 hours), already used or cancelled. ',
        'Create a new code in the app: Settings → Account → Move to a new device. The account was not deleted.',
      ], true);
      return;
    }
    if (res.status === 409 && error === 'in_room') {
      showResult('error', 'The account is in an online room', [
        'Leave the room in the app, or wait until it closes (after up to 2 hours without activity), then try ',
        'again with the same code. The account was not deleted and the code was not used up.',
      ], true);
      return;
    }
    if (res.status === 403 && error === 'admin_account') {
      showResult('error', 'This account cannot be deleted here', [
        'It has staff access to Blindspot’s administration. Its staff access must be removed first. ',
        'The account was not deleted.',
      ], true);
      return;
    }
    if (res.status === 429) {
      var s = retryAfter(res, body);
      var when = s ? 'Try again in ' + waitText(s) + (clockAt(s) ? ' (after ' + clockAt(s) + ')' : '') + '.' : 'Try again later.';
      showResult('error', 'Too many attempts', [
        'There have been too many attempts from your network. ' + when + ' The account was not deleted.',
      ], true);
      if (s) {
        againButton.disabled = true;
        againButton.textContent = 'Try again (wait ' + waitText(s) + ')';
        clearTimeout(retryTimer);
        retryTimer = setTimeout(function () {
          againButton.disabled = false;
          againButton.textContent = 'Try again';
        }, s * 1000);
      }
      return;
    }
    showResult('error', 'Something went wrong', [
      'We could not confirm that the account was deleted (error ' + (error || 'HTTP ' + res.status) + '). ',
      'Try again in a few minutes. If the code no longer works, create a new one in the app. If it keeps failing, see ',
      contactLink,
      '.',
    ], true);
  }

  function send(code) {
    busy = true;
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    statusLine.textContent = 'Deleting the account…';
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS) : 0;
    var done = function () {
      clearTimeout(timer);
      busy = false;
      confirmButton.disabled = false;
      cancelButton.disabled = false;
    };
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY },
      body: JSON.stringify({ op: 'delete_with_code', code: format(code) }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: ctrl ? ctrl.signal : undefined,
    })
      .then(function (res) {
        return res.json().then(
          function (body) { return { res: res, body: body }; },
          function () { return { res: res, body: null }; }
        );
      })
      .then(function (r) {
        done();
        pending = null;
        handle(r.res, r.body);
      })
      .catch(function (e) {
        done();
        var timedOut = e && e.name === 'AbortError';
        showResult('error', timedOut ? 'No answer from the server' : 'Could not reach the server', [
          timedOut
            ? 'The server did not answer in time, so we do not know whether the account was deleted. Wait a minute, then try again: if the code no longer works, the account may already be deleted. '
            : 'Check your internet connection and try again. The account was not deleted. ',
          'If it keeps failing, see ',
          contactLink,
          '.',
        ], true);
      });
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    var code = normalize(input.value);
    var raw = input.value.trim();
    setError(input, codeError, code ? '' : raw
      ? 'This does not look like a transfer code. A code has 16 letters and digits, for example ABCD-EFGH-JKMN-PQRS.'
      : 'Enter the transfer code.');
    setError(understand, understandError, understand.checked ? '' : 'Tick this box to confirm that you understand.');
    if (!code) { input.focus(); return; }
    if (!understand.checked) { understand.focus(); return; }
    pending = code;
    input.value = format(code);
    confirmCode.textContent = format(code);
    statusLine.textContent = '';
    show('confirm');
    confirmTitle.focus();
  });

  confirmButton.addEventListener('click', function () {
    if (busy || !pending) return;
    send(pending);
  });

  cancelButton.addEventListener('click', function () {
    if (busy) return;
    pending = null;
    show('form');
    input.focus();
  });

  againButton.addEventListener('click', function () {
    clearTimeout(retryTimer);
    show('form');
    input.focus();
  });
})();
