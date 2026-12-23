'use strict';

// A resume, opened from "Preview" in the Autofill panel. The file comes
// through the service worker (your autofill token never reaches a page);
// PDFs show in the browser's PDF viewer, Word files can be downloaded.
(async () => {
  const $ = (id) => document.getElementById(id);
  const id = decodeURIComponent(location.hash.slice(1));
  const ask = async (type, params = {}) => {
    const r = await chrome.runtime.sendMessage({ type: 'autofill:' + type, ...params });
    if (!r?.ok) throw new Error(r?.error || 'The extension could not answer.');
    return r.data;
  };
  try {
    if (id.startsWith('local:')) {
      const account = await ask('getProfile');
      const listed = (await ask('tailored', { binding: account.binding })).tailored.find((t) => t.id === id);
      if (!listed) throw new Error('That tailored resume isn’t on the job board any more.');
      const r = await ask('tailoredFile', { companyKey: listed.companyKey, binding: account.binding });
      const name = listed.fileName || 'Tailored resume.pdf';
      document.title = name;
      $('title').textContent = name;
      $('file').textContent = 'Tailored resume (on the job board)';
      const bytes = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const download = $('download');
      download.href = url;
      download.download = name;
      download.hidden = false;
      const frame = document.createElement('iframe');
      frame.title = name;
      frame.src = url;
      $('main').replaceChildren(frame);
      return;
    }
    const account = await ask('getProfile');
    const resume = account.resumes.find((r) => r.id === id);
    if (!resume) throw new Error('That resume isn’t in your account any more.');
    const name = resume.title || resume.fileName;
    document.title = name;
    $('title').textContent = name;
    $('file').textContent = resume.fileName;
    const file = await ask('getResume', { id, binding: account.binding });
    const mimeType = file.mimeType || resume.mimeType;
    const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    const download = $('download');
    download.href = url;
    download.download = file.fileName || resume.fileName;
    download.hidden = false;
    if (mimeType === 'application/pdf') {
      const frame = document.createElement('iframe');
      frame.title = resume.title || 'Resume';
      frame.src = url;
      $('main').replaceChildren(frame);
    } else {
      $('message').textContent = 'Word files can’t be shown here. Download it, or open Preview on the Resumes page of the job board.';
    }
  } catch (err) {
    $('message').textContent = err.message;
  }
})();
