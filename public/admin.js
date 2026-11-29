const $ = (s) => document.querySelector(s);
let session,
  page = 1;
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
async function api(url, method, body) {
  const r = await fetch(url, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...(method
      ? {
          method,
          headers: { 'content-type': 'application/json', 'x-csrf-token': session?.csrfToken ?? '' },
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
const statuses = {
  pending: 'بانتظار المراجعة',
  published: 'منشورة',
  hidden: 'مخفية',
  closed: 'مغلقة',
};
async function jobs() {
  const data = await api(
    '/api/admin/jobs?' + new URLSearchParams({ status: $('#jobStatus').value, page }),
  );
  $('#jobs').innerHTML =
    data.items
      .map(
        (j) =>
          `<article class="admin-row"><h3>${esc(j.title)}</h3><p>${esc(j.company)} · ${esc(j.city)} · ${esc(j.source)}</p><p>${esc(j.description)}</p><p>${j.applyUrl ? '<a class="text-link" rel="noopener noreferrer" target="_blank" href="' + esc(j.applyUrl) + '">فتح رابط التقديم للتحقق</a>' : 'لا يوجد رابط تقديم'}</p><div class="row-controls"><select aria-label="حالة الإعلان" data-status="${esc(j.id)}">${Object.entries(
            statuses,
          )
            .map(
              ([value, label]) =>
                '<option value="' +
                value +
                '" ' +
                (j.status === value ? 'selected' : '') +
                '>' +
                label +
                '</option>',
            )
            .join(
              '',
            )}</select><button data-save="${esc(j.id)}" class="secondary">حفظ الحالة</button></div></article>`,
      )
      .join('') || '<p>لا توجد وظائف بهذه الحالة.</p>';
  $('#page').textContent = 'صفحة ' + page;
  $('#previous').disabled = page === 1;
  $('#next').disabled = data.items.length < 30;
}
async function managers() {
  const [data, users, log] = await Promise.all([
    api('/api/admin/sources'),
    api('/api/admin/users'),
    api('/api/admin/audit'),
  ]);
  $('#sources').innerHTML =
    data.sources
      .map(
        (s) =>
          '<p>' +
          esc(s.name) +
          ' — ' +
          (s.enabled ? 'مفعّل' : 'معطّل') +
          ' <button class="secondary" data-source="' +
          esc(s.id) +
          '" data-enabled="' +
          !s.enabled +
          '">' +
          (s.enabled ? 'تعطيل' : 'تفعيل') +
          '</button></p>',
      )
      .join('') || '<p>لم يُربط مصدر وظائف بعد.</p>';
  $('#syncRuns').innerHTML = data.runs
    .map(
      (r) =>
        '<p>' +
        esc(r.source_id) +
        ' · ' +
        esc(r.status) +
        ' · مستورد: ' +
        r.imported +
        ' · مرفوض: ' +
        r.rejected +
        ' ' +
        esc(r.error_code ?? '') +
        '</p>',
    )
    .join('');
  $('#users').innerHTML = users.items
    .map(
      (u) =>
        '<div class="admin-row"><p>' +
        esc(u.name) +
        ' — ' +
        esc(u.email) +
        '</p>' +
        (u.id === session.user.id
          ? '<p>حسابك الحالي</p>'
          : '<div class="row-controls"><select data-role="' +
            esc(u.id) +
            '" aria-label="الدور">' +
            [
              ['user', 'مستخدم'],
              ['moderator', 'مشرف محتوى'],
              ['admin', 'مدير'],
            ]
              .map(
                ([v, l]) =>
                  '<option value="' +
                  v +
                  '" ' +
                  (u.role === v ? 'selected' : '') +
                  '>' +
                  l +
                  '</option>',
              )
              .join('') +
            '</select><label><input type="checkbox" data-active="' +
            esc(u.id) +
            '" ' +
            (u.active ? 'checked' : '') +
            '> مفعل</label><button class="secondary" data-user="' +
            esc(u.id) +
            '">حفظ الصلاحيات</button></div>') +
        '</div>',
    )
    .join('');
  $('#audit').innerHTML = log.items
    .map(
      (a) =>
        '<p>' +
        new Date(a.created_at).toLocaleString('ar-SA') +
        ' · ' +
        esc(a.action) +
        ' · ' +
        esc(a.target ?? '') +
        '</p>',
    )
    .join('');
}
$('#jobs').onclick = async (e) => {
  const b = e.target.closest('[data-save]');
  if (!b) return;
  b.disabled = true;
  try {
    await api('/api/admin/jobs/' + b.dataset.save, 'PATCH', {
      status: document.querySelector('[data-status="' + b.dataset.save + '"]').value,
    });
    await jobs();
    $('#message').textContent = 'تم حفظ حالة الوظيفة';
  } catch (e) {
    error(e);
  } finally {
    b.disabled = false;
  }
};
$('#jobStatus').onchange = () => {
  page = 1;
  jobs().catch(error);
};
$('#refresh').onclick = () => jobs().catch(error);
$('#previous').onclick = () => {
  if (page > 1) {
    page--;
    jobs().catch(error);
  }
};
$('#next').onclick = () => {
  page++;
  jobs().catch(error);
};
$('#jobForm').onsubmit = async (e) => {
  e.preventDefault();
  const button = e.target.querySelector('button');
  button.disabled = true;
  try {
    const f = Object.fromEntries(new FormData(e.target));
    const body = {
      ...f,
      externalId: crypto.randomUUID(),
      country: 'SA',
      experience: f.experience === '' ? null : Number(f.experience),
      salaryMin: f.salaryMin === '' ? null : Number(f.salaryMin),
      salaryMax: f.salaryMax === '' ? null : Number(f.salaryMax),
      skills: f.skills
        .split(/[,،]/)
        .map((s) => s.trim())
        .filter(Boolean),
      applyUrl: f.applyUrl || null,
      publishedAt: new Date().toISOString(),
      expiresAt: null,
    };
    await api('/api/admin/jobs', 'POST', body);
    e.target.reset();
    $('#jobStatus').value = 'pending';
    page = 1;
    await jobs();
    $('#message').textContent = 'حُفظت الوظيفة بانتظار المراجعة';
  } catch (e) {
    error(e);
  } finally {
    button.disabled = false;
  }
};
$('#managerOnly').onclick = async (e) => {
  const source = e.target.closest('[data-source]'),
    user = e.target.closest('[data-user]');
  if (!source && !user) return;
  try {
    if (source)
      await api('/api/admin/sources/' + encodeURIComponent(source.dataset.source), 'PATCH', {
        enabled: source.dataset.enabled === 'true',
      });
    if (user) {
      const id = user.dataset.user;
      await api('/api/admin/users/' + id, 'PATCH', {
        role: document.querySelector('[data-role="' + id + '"]').value,
        active: document.querySelector('[data-active="' + id + '"]').checked,
      });
    }
    await managers();
    $('#message').textContent = 'تم حفظ الإعدادات';
  } catch (e) {
    error(e);
  }
};
(async () => {
  session = await api('/api/auth/me');
  if (!session.user || session.needsMfa || session.needsMfaSetup) {
    location.replace('/account.html');
    return;
  }
  if (!['admin', 'moderator'].includes(session.user.role))
    throw new Error('هذه الصفحة مخصصة للمشرفين');
  $('#adminContent').hidden = false;
  $('#message').textContent = '';
  await jobs();
  if (session.user.role === 'admin') {
    $('#managerOnly').hidden = false;
    await managers();
  }
})().catch(error);
