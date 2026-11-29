const $ = (s) => document.querySelector(s);
let state,
  setup = false;
async function api(url, body) {
  const r = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...(body
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': state?.csrfToken ?? '' },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.message ?? 'تعذر إكمال الطلب');
  return data;
}
function error(e) {
  $('#message').textContent = e.message;
}
async function beginSetup() {
  const data = await api('/api/auth/mfa/setup', {});
  setup = true;
  $('#setupSecret').hidden = false;
  $('#secretValue').textContent = data.secret;
  $('#mfaSection').hidden = false;
  $('#profileSection').hidden = true;
  $('#mfaExplanation').textContent =
    'امسح أو أدخل المفتاح في تطبيق المصادقة ثم أدخل الرمز لتأكيد التفعيل.';
}
async function refresh() {
  state = await api('/api/auth/me');
  $('#loginSection').hidden = !!state.user;
  $('#profileSection').hidden = !state.user || state.needsMfa || state.needsMfaSetup;
  $('#logout').hidden = !state.user;
  $('#mfaSection').hidden = !state.needsMfa && !state.needsMfaSetup;
  $('#setupSecret').hidden = true;
  $('#secretValue').textContent = '';
  setup = false;
  if (!state.user) return;
  $('#welcome').textContent = 'أهلًا، ' + state.user.name;
  $('#accountEmail').textContent = state.user.email;
  $('#adminLink').hidden = state.user.role === 'user';
  $('#enableMfa').hidden = state.mfaEnabled;
  if (state.needsMfaSetup) {
    $('#mfaExplanation').textContent = 'حسابات الإدارة تحتاج تفعيل التحقق الثنائي قبل استخدامها.';
    await beginSetup();
  }
}
async function submit(form, action) {
  const button = form.querySelector('button');
  button.disabled = true;
  $('#message').textContent = '';
  try {
    await action();
  } catch (e) {
    error(e);
  } finally {
    button.disabled = false;
  }
}
$('#loginForm').onsubmit = (e) => {
  e.preventDefault();
  submit(e.target, async () => {
    await api('/api/auth/login', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    await refresh();
  });
};
$('#registerForm').onsubmit = (e) => {
  e.preventDefault();
  submit(e.target, async () => {
    await api('/api/auth/register', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    await refresh();
  });
};
$('#mfaForm').onsubmit = (e) => {
  e.preventDefault();
  submit(e.target, async () => {
    await api(
      setup ? '/api/auth/mfa/confirm' : '/api/auth/mfa/verify',
      Object.fromEntries(new FormData(e.target)),
    );
    e.target.reset();
    await refresh();
    $('#message').textContent = 'تم التحقق بنجاح';
  });
};
$('#enableMfa').onclick = () => beginSetup().catch(error);
$('#logout').onclick = async () => {
  try {
    await api('/api/auth/logout', {});
    state = null;
    await refresh();
    $('#message').textContent = 'تم تسجيل الخروج';
  } catch (e) {
    error(e);
  }
};
refresh().catch(error);
