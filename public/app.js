const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
let session = null,
  saved = new Set(),
  savedOnly = false,
  page = 1,
  total = 0,
  items = [],
  pending,
  debounce;
const fmt = (n) => Number(n).toLocaleString('ar-SA');
async function api(url, options = {}) {
  const r = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {
      ...(options.method
        ? { 'content-type': 'application/json', 'x-csrf-token': session?.csrfToken ?? '' }
        : {}),
      ...options.headers,
    },
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.message ?? 'تعذر إكمال الطلب');
  return d;
}
async function account() {
  session = await api('/api/auth/me');
  if (session.user && !session.needsMfa && !session.needsMfaSetup)
    saved = new Set((await api('/api/me/saved')).ids);
  else saved = new Set();
  $('#savedCount').textContent = saved.size;
  $('.account-link').textContent = session.user ? 'حسابي' : 'تسجيل الدخول';
}
function selected(name) {
  return $$(`input[name="${name}"]:checked`)
    .map((x) => x.value)
    .join(',');
}
function params() {
  const p = new URLSearchParams({
    q: $('#query').value.trim(),
    city: $('#city').value,
    mode: selected('mode'),
    contract: selected('contract'),
    education: $('#education').value,
    experience: $('#experience').value,
    minSalary: $('#salary').value,
    includeUnknown: String($('#unknown').checked),
    sort: $('#sort').value,
    page: String(page),
    pageSize: '12',
    saved: String(savedOnly),
  });
  return p;
}
const icon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4V3Z"/></svg>';
function salary(j) {
  return j.salary === null
    ? 'الراتب غير معلن'
    : fmt(j.salary) + (j.max !== null ? ' – ' + fmt(j.max) : '') + ' ر.س / شهر';
}
function card(j) {
  return `<article class="job"><div class="job-head"><div class="company-logo">${esc(j.company.slice(0, 1))}</div><div><h3 class="job-title"><button data-detail="${esc(j.id)}">${esc(j.title)}</button></h3><span class="company">${esc(j.company)}${j.demo ? ' · مثال توضيحي' : ''}</span></div><button class="save ${saved.has(j.id) ? 'saved' : ''}" data-save="${esc(j.id)}" aria-label="${saved.has(j.id) ? 'إلغاء حفظ' : 'حفظ'} ${esc(j.title)}" aria-pressed="${saved.has(j.id)}">${icon}</button></div><div class="job-meta"><span>${esc(j.city)}</span><span>${j.exp === null ? 'الخبرة غير محددة' : j.exp === 0 ? 'بدون خبرة' : fmt(j.exp) + ' سنوات خبرة'}</span><span>${esc(j.education)}</span></div><div class="tags"><span class="tag mode">${esc(j.mode)}</span><span class="tag">عقد ${esc(j.contract)}</span>${j.skills
    .slice(0, 2)
    .map((s) => '<span class="tag">' + esc(s) + '</span>')
    .join(
      '',
    )}</div><div class="job-bottom"><span class="salary">${salary(j)}</span><span class="date">${new Date(j.publishedAt).toLocaleDateString('ar-SA')}</span><button class="detail-button" data-detail="${esc(j.id)}">عرض التفاصيل</button></div></article>`;
}
function paint() {
  $('#jobs').innerHTML = items.length
    ? items.map(card).join('')
    : '<div class="empty"><h3>لا توجد وظائف مطابقة</h3><p>جرّب تعديل الفلاتر أو عد لاحقًا لاكتشاف فرص جديدة.</p></div>';
  $('#count').textContent = fmt(total) + ' فرص';
  $('#resultsTitle').firstChild.textContent = savedOnly ? 'وظائفك المحفوظة ' : 'اكتشف الفرص ';
  $('#allTab').classList.toggle('active', !savedOnly);
  $('#savedTab').classList.toggle('active', savedOnly);
  $('#savedCount').textContent = saved.size;
  $('#pageStatus').textContent = total ? `صفحة ${fmt(page)} من ${fmt(Math.ceil(total / 12))}` : '';
  $('#previousPage').disabled = page === 1;
  $('#nextPage').disabled = page * 12 >= total;
  $('#salaryLabel').textContent = +$('#salary').value
    ? fmt($('#salary').value) + ' ر.س'
    : 'أي راتب';
  $('#chips').innerHTML = [
    $('#query').value,
    $('#city').value,
    selected('mode'),
    selected('contract'),
    $('#education').value,
  ]
    .filter(Boolean)
    .map((t) => '<span class="chip">' + esc(t) + '</span>')
    .join('');
}
async function load(resetPage = false) {
  if (resetPage) page = 1;
  pending?.abort();
  pending = new AbortController();
  const controller = pending;
  $('#jobs').setAttribute('aria-busy', 'true');
  try {
    const data = await api('/api/jobs?' + params(), { signal: controller.signal });
    items = data.items;
    total = data.total;
    paint();
  } catch (e) {
    if (e.name === 'AbortError') return;
    $('#jobs').innerHTML =
      '<div class="error-box"><h3>تعذر تحميل الوظائف</h3><p>' +
      esc(
        navigator.onLine ? e.message : 'أنت دون اتصال. البحث والمفضلة يحتاجان اتصالًا بالإنترنت.',
      ) +
      '</p><button id="retry" class="secondary">إعادة المحاولة</button></div>';
    $('#retry').onclick = () => load();
    $('#count').textContent = '';
    $('#nextPage').disabled = true;
    $('#previousPage').disabled = true;
  } finally {
    if (controller === pending) $('#jobs').removeAttribute('aria-busy');
  }
}
async function toggleSave(id) {
  if (!session?.user || session.needsMfa || session.needsMfaSetup) {
    location.href = '/account.html';
    return;
  }
  try {
    await api('/api/me/saved/' + encodeURIComponent(id), {
      method: saved.has(id) ? 'DELETE' : 'PUT',
      body: '{}',
    });
    saved.has(id) ? saved.delete(id) : saved.add(id);
    if (savedOnly) await load();
    else paint();
    const b = $('#detailSave');
    if (b) b.textContent = saved.has(id) ? 'إلغاء حفظ الوظيفة' : 'حفظ الوظيفة';
  } catch (e) {
    toast(e.message);
  }
}
async function details(id) {
  try {
    const j = await api('/api/jobs/' + encodeURIComponent(id));
    let apply = '';
    if (j.applyUrl && !j.demo && new URL(j.applyUrl).protocol === 'https:')
      apply =
        '<a class="primary" href="' +
        esc(j.applyUrl) +
        '" target="_blank" rel="noopener noreferrer">التقديم لدى المصدر</a>';
    $('#detailContent').innerHTML =
      `<h2>${esc(j.title)}</h2><p>${esc(j.company)} · ${esc(j.city)}</p><div class="detail-grid"><div><small>طريقة العمل</small>${esc(j.mode)}</div><div><small>نوع العقد</small>${esc(j.contract)}</div><div><small>المؤهل</small>${esc(j.education)}</div><div><small>الراتب</small>${salary(j)}</div></div><h3>عن الفرصة</h3><p class="job-description">${esc(j.description)}</p><div class="tags">${j.skills.map((s) => '<span class="tag">' + esc(s) + '</span>').join('')}</div><p class="detail-intro">المصدر: ${esc(j.source)} · آخر تحديث: ${new Date(j.updatedAt).toLocaleDateString('ar-SA')}</p>${j.demo ? '<p class="detail-disclaimer">هذه وظيفة توضيحية، ولا يتوفر تقديم فعلي عليها.</p>' : apply || '<p>لا يتوفر رابط تقديم لهذا الإعلان.</p>'}<button class="secondary" id="detailSave">${saved.has(id) ? 'إلغاء حفظ الوظيفة' : 'حفظ الوظيفة'}</button>`;
    $('#detailSave').onclick = () => toggleSave(id);
    $('#details').showModal();
  } catch (e) {
    toast(e.message);
  }
}
let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 3500);
}
$('#searchForm').onsubmit = (e) => {
  e.preventDefault();
  load(true);
};
$('#query').oninput = () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => load(true), 300);
};
$$('select,input[type=checkbox],input[type=range]').forEach((e) => (e.onchange = () => load(true)));
$('#reset').onclick = () => {
  $('#query').value = '';
  $('#city').value = '';
  $('#experience').value = '';
  $('#education').value = '';
  $('#salary').value = '0';
  $('#unknown').checked = true;
  $$('input[name]').forEach((e) => (e.checked = false));
  load(true);
};
$('#allTab').onclick = () => {
  savedOnly = false;
  load(true);
};
$('#savedTab').onclick = () => {
  if (!session?.user) {
    location.href = '/account.html';
    return;
  }
  savedOnly = true;
  load(true);
};
$$('[data-query]').forEach(
  (b) =>
    (b.onclick = () => {
      $('#query').value = b.dataset.query;
      load(true);
    }),
);
$('#remoteQuick').onclick = () => {
  const input = $('input[value="عن بُعد"]');
  input.checked = !input.checked;
  load(true);
};
$('#mobileFilters').onclick = () =>
  $('#mobileFilters').setAttribute('aria-expanded', $('#filters').classList.toggle('open'));
$('#previousPage').onclick = () => {
  if (page > 1) {
    page--;
    load();
  }
};
$('#nextPage').onclick = () => {
  if (page * 12 < total) {
    page++;
    load();
  }
};
$('#jobs').onclick = (e) => {
  const save = e.target.closest('[data-save]'),
    detail = e.target.closest('[data-detail]');
  if (save) toggleSave(save.dataset.save);
  if (detail) details(detail.dataset.detail);
};
$('#closeDialog').onclick = () => $('#details').close();
account()
  .catch(() => {
    session = null;
  })
  .finally(() => load());
