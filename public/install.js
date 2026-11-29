(() => {
  const button = document.getElementById('installApp');
  const status = document.getElementById('offlineStatus');
  const dialog = document.getElementById('installHelp');
  let installPrompt;
  const standalone = () =>
    matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const update = () => {
    button.textContent = standalone() ? 'مسار مثبت على جهازك' : 'تثبيت مسار على الجهاز';
    button.disabled = standalone();
  };
  update();
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    update();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    button.textContent = 'تم تثبيت مسار';
    button.disabled = true;
  });
  button.addEventListener('click', async () => {
    if (installPrompt) {
      const prompt = installPrompt;
      installPrompt = null;
      try {
        await prompt.prompt();
        await prompt.userChoice;
      } catch {
        dialog.showModal();
      }
    } else dialog.showModal();
  });
  document.getElementById('closeInstallHelp').onclick = () => dialog.close();
  if ('serviceWorker' in navigator && window.isSecureContext && location.protocol !== 'file:') {
    navigator.serviceWorker
      .register('./sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        status.textContent = 'واجهة الموقع جاهزة دون إنترنت؛ البحث والحسابات تحتاج اتصالًا.';
      })
      .catch(() => {
        status.textContent = 'تعذر تجهيز الاستخدام بدون إنترنت. أعد تحميل الصفحة والمحاولة.';
      });
  } else {
    status.textContent =
      'يمكن تنزيل الملفات الآن. التثبيت كتطبيق يحتاج متصفحًا داعمًا ورابط HTTPS أو المعاينة المحلية.';
  }
})();
