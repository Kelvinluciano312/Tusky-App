// Tusky AI connector consent page (issue #87). No framework, no storage:
// the Supabase session lives only in memory and is signed out (this session
// only, never the phone's) as soon as the decision is sent.
(function () {
  'use strict';
  var cfg = window.TUSKY_CONNECT;
  var $ = function (id) { return document.getElementById(id); };
  var handle = new URLSearchParams(location.search).get('request') || '';
  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  var session = null;
  var email = '';

  // Drop the handle from the address bar and history.
  try { history.replaceState(null, '', location.pathname); } catch (_) { /* ignore */ }

  function show(id) {
    ['loading', 'error', 'request', 'done'].forEach(function (s) { $(s).hidden = s !== id; });
  }
  function fail(msg) { $('error-text').textContent = msg; show('error'); }
  function setErr(id, msg) { var el = $(id); el.textContent = msg || ''; el.hidden = !msg; }
  function busy(btn, on) { $(btn).disabled = on; }

  async function api(path, opts) {
    var res = await fetch(cfg.oauthBase + path, Object.assign({ cache: 'no-store', credentials: 'omit' }, opts));
    var body = null;
    try { body = await res.json(); } catch (_) { /* empty */ }
    return { status: res.status, body: body || {} };
  }

  async function finish(redirectTo, text) {
    if (session) { try { await sb.auth.signOut({ scope: 'local' }); } catch (_) { /* ignore */ } }
    session = null;
    $('done-text').textContent = text;
    show('done');
    location.replace(redirectTo);
  }

  async function decide(decision) {
    var headers = { 'Content-Type': 'application/json' };
    if (decision === 'approve' && session) headers.Authorization = 'Bearer ' + session.access_token;
    var r = await api('/approve', { method: 'POST', headers: headers, body: JSON.stringify({ request: handle, decision: decision }) });
    return r;
  }

  async function deny() {
    var r = await decide('deny');
    if (r.status === 200 && r.body.redirect_to) return finish(r.body.redirect_to, 'Cancelled. Returning to your AI app…');
    fail('This request already ended. You can close this window.');
  }

  async function approve() {
    busy('approve', true);
    setErr('confirm-error', '');
    try {
      var r = await decide('approve');
      if (r.status === 200 && r.body.redirect_to) return finish(r.body.redirect_to, 'Connected. Returning to your AI app…');
      if (r.status === 403 && r.body.error === 'two_factor_required') return startCode();
      if (r.status === 403 && r.body.error === 'plan_required') {
        return setErr('confirm-error', 'AI connectors come with Tusk and Tusk Herd (and the free trial). Upgrade in the Tusky app, then try again.');
      }
      if (r.status === 404 || r.status === 409) return fail('This sign-in link expired. Start again from your AI app.');
      setErr('confirm-error', 'Something went wrong. Try again.');
    } finally {
      busy('approve', false);
    }
  }

  async function startCode() {
    $('signin').hidden = true;
    $('confirm').hidden = true;
    $('code').hidden = false;
    $('code-email').textContent = email;
    var res = await sb.auth.signInWithOtp({ email: email, options: { shouldCreateUser: false } });
    if (res.error) setErr('code-error', 'We could not send a code right now. Wait a minute and try again.');
    $('code-input').focus();
  }

  async function submitCode(ev) {
    ev.preventDefault();
    var code = $('code-input').value.replace(/\s+/g, '');
    if (!/^\d{6,10}$/.test(code)) return setErr('code-error', 'Enter the code from the email.');
    busy('code-btn', true);
    setErr('code-error', '');
    try {
      var res = await fetch(cfg.supabaseUrl + '/functions/v1/two-factor', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token, apikey: cfg.publishableKey },
        body: JSON.stringify({ code: code }),
      });
      if (!res.ok) return setErr('code-error', res.status === 429 ? 'Too many tries. Wait a bit and start again.' : 'That code did not work.');
      $('code').hidden = true;
      $('confirm').hidden = false;
      await approve();
    } finally {
      busy('code-btn', false);
    }
  }

  async function signIn(ev) {
    ev.preventDefault();
    email = $('email').value.trim();
    var password = $('password').value;
    if (!email || !password) return setErr('signin-error', 'Enter your email and password.');
    busy('signin-btn', true);
    setErr('signin-error', '');
    try {
      var res = await sb.auth.signInWithPassword({ email: email, password: password });
      $('password').value = '';
      if (res.error || !res.data.session) return setErr('signin-error', 'Wrong email or password.');
      session = res.data.session;
      $('who').textContent = email;
      $('signin').hidden = true;
      $('confirm').hidden = false;
    } finally {
      busy('signin-btn', false);
    }
  }

  async function load() {
    if (!/^tkq_[A-Za-z0-9_-]{43}$/.test(handle)) return fail('This link is incomplete.');
    var r = await api('/request?request=' + encodeURIComponent(handle), { method: 'GET' });
    if (r.status !== 200) return fail('This sign-in link expired. Start again from your AI app.');
    var c = r.body.client;
    $('client-name').textContent = c.name;
    $('title').textContent = 'Connect ' + c.name + ' to Tusky';
    $('verified').hidden = !c.verified;
    $('unverified').hidden = !!c.verified;
    $('redirect-host').textContent = c.redirect_host || 'an app on this device';
    var list = $('scopes');
    r.body.scopes.forEach(function (s) {
      var li = document.createElement('li');
      li.textContent = s.label;
      list.appendChild(li);
    });
    show('request');
    $('email').focus();
  }

  $('signin').addEventListener('submit', signIn);
  $('code').addEventListener('submit', submitCode);
  $('approve').addEventListener('click', approve);
  ['deny', 'deny2', 'deny3'].forEach(function (id) { $(id).addEventListener('click', deny); });
  load().catch(function () { fail('Tusky could not load this request. Check your connection and try again.'); });
})();
