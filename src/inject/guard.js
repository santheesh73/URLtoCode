// Always on, in every copy. A copied page must never be able to collect a secret or send a form.
(() => {
  const NAMES = /passw|passcode|\bpwd\b|card.?(num|no\b)|cc.?(num|no\b|csc|cvv|exp)|cvv|cvc|\bcsc\b|security.?code|one.?time|\botp\b|2fa|mfa|verification.?code|\bssn\b|\biban\b|\bpin\b/i;
  const AUTOCOMPLETE = /password|one-time-code|\bcc-/i;
  const known = new WeakSet();
  const getAttr = Element.prototype.getAttribute;

  function isSecret(el) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
    if (known.has(el)) return true;
    if (/^(checkbox|radio|button|submit|reset|image|file|range|color|hidden)$/.test(el.type)) return false;
    const hints = ['name', 'id', 'placeholder', 'aria-label'].map((a) => getAttr.call(el, a) || '').join(' ');
    const secret = el.type === 'password' || AUTOCOMPLETE.test(getAttr.call(el, 'autocomplete') || '') || NAMES.test(hints);
    if (secret) known.add(el);
    return secret;
  }
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  const targetOf = (event) => event.composedPath()[0];

  for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'paste', 'drop', 'compositionstart']) {
    window.addEventListener(type, (event) => {
      if (isSecret(targetOf(event)) && event.key !== 'Tab') stop(event);
    }, true);
  }
  // Autofill and password managers write the value without key events.
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  for (const type of ['input', 'change', 'focusin', 'focusout']) {
    window.addEventListener(type, (event) => {
      const el = targetOf(event);
      if (!isSecret(el)) return;
      if (el instanceof HTMLInputElement) value.set.call(el, '');
      if (type === 'focusin') el.readOnly = true;
      else if (type !== 'focusout') stop(event);
    }, true);
  }

  window.addEventListener('submit', stop, true);
  HTMLFormElement.prototype.submit = function submit() {};
  HTMLFormElement.prototype.requestSubmit = function requestSubmit() {};
})();
