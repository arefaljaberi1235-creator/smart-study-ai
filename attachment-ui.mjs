const MAX_FILE = 18 * 1024 * 1024;
export const MAX_QUESTION = 6000;
const MAX_PREVIEW = 24000;
const TIMEOUT = 120_000;
const extOf = name => /\.([a-z0-9]+)$/i.exec(name || '')?.[1].toLowerCase() || '';

export function combineQuestion(question, extracted) {
  const text = extracted.trim();
  if (!text) return null;
  const prompt = question.trim();
  const combined = prompt ? prompt + '\n\n' + text : text;
  return combined.length <= MAX_QUESTION ? combined : null;
}

export function normalizePreview(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n').trim();
}

function duration(controller) {
  return setTimeout(() => controller.abort('time-limit'), TIMEOUT);
}

export function mountAttachments(doc = document, modules = {}) {
  const get = id => doc.getElementById(id);
  const attach = get('attachBtn'), menu = get('attachMenu');
  const camera = get('camera'), file = get('file');
  const panel = get('attachmentReview'), output = get('attachmentText');
  const note = get('attachmentStatus'), title = get('attachmentName');
  const insert = get('attachmentInsert'), remove = get('attachmentRemove');
  const question = get('question'), solve = get('solve');
  const ocrLanguage = get('ocrLanguage'), retry = get('attachmentRetry');
  const loadImages = modules.image ?? (() => import('./image-ocr.mjs'));
  const loadDocs = modules.document ?? (() => import('./document-text.mjs'));
  let pending, pickedImage, blocking = false;

  function status(text) { note.textContent = text; note.hidden = !text; }
  function reset() {
    pending?.abort();
    pending = undefined;
    pickedImage = undefined;
    if (retry) retry.hidden = true;
    output.disabled = false;
    blocking = false;
    menu.hidden = true;
    attach.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    output.value = '';
    title.textContent = '';
    camera.value = file.value = '';
    insert.disabled = true;
    status('');
  }
  function errorMessage(error, timedOut) {
    if (timedOut) return 'أخذت القراءة وقتاً طويلاً. جرّب صورة أو ملفاً أصغر.';
    const code = String(error?.code || '').toLowerCase();
    if (code.includes('password') || code==='protected' || error?.name === 'PasswordException')
      return 'الملف محمي بكلمة مرور. أرفق نسخة غير محمية إذا كان مسموحاً لك.';
    if (code.includes('no_text') || code.includes('no-text')) return 'لم يظهر نص واضح. جرّب صورة أوضح أو ملفاً يحتوي على نص يمكن تحديده.';
    if (code.includes('format') || code.includes('unsupported') || code.includes('decode'))
      return 'تعذر قراءة هذه الصيغة على جهازك. جرّب صورة JPG أو PNG، أو احفظ المستند بصيغة PDF حديثة.';
    return 'تعذرت قراءة المرفق. تأكد أن الملف سليم وأن النص واضح. قد يلزم الإنترنت لتحميل أدوات القراءة أول مرة.';
  }
  async function read(blob, fromCamera) {
    reset();
    if (!blob) return;
    const extension = extOf(blob.name);
    const knownDoc = ['pdf','doc','docx','docm','rtf','odt','xls','xlsx','xlsm','xlsb','ods','ppt','pptx','pptm','odp','txt','csv','tsv','md','html','htm','xml','json','log'].includes(extension);
    const image = fromCamera || (!knownDoc && String(blob.type || '').startsWith('image/')) ||
      ['jpg','jpeg','jfif','png','webp','bmp','gif','avif','heic','heif','tif','tiff','ico'].includes(extension);
    if (image) pickedImage = {blob,fromCamera};
    title.textContent = blob.name || 'صورة من الكاميرا';
    panel.hidden = false;
    blocking = true;
    if (!blob.size || blob.size > MAX_FILE) {
      status(blob.size ? 'الحد الأقصى للملف 18 ميغابايت.' : 'الملف فارغ.');
      return;
    }
    const controller = new AbortController();
    pending = controller;
    const timeout = duration(controller);
    const signal = controller.signal;
    output.disabled = true;
    status('جاري استخراج النص هنا على جهازك…');
    let imageConfidence;
    const onProgress = update => {
      if (pending !== controller || signal.aborted) return;
      const value = typeof update === 'number' ? update : update?.progress;
      if (Number.isFinite(value) && value >= 0 && value <= 1)
        status('جاري استخراج النص: ' + Math.round(value * 100) + '٪');
    };
    try {
      const options = {signal,onProgress,language:ocrLanguage?.value};
      const result = image
        ? await (await loadImages()).extractImageText(blob, { ...options, onConfidence: value => { imageConfidence = value; } })
        : await (await loadDocs()).extractDocumentText(blob, {
          ...options,
          extractImageText: async (page, pageOptions = {}) => (await loadImages()).extractImageText(page, {
            ...options, ...pageOptions,
          }),
        });
      if (signal.aborted) throw new Error('aborted');
      if (pending !== controller) return;
      const text = normalizePreview(result);
      if (!text) {
        status('ما ظهر نص واضح. جرّب صورة أوضح أو اكتب السؤال في المعاينة وأضفه يدوياً.');
        return;
      }
      output.value = text.slice(0, MAX_PREVIEW);
      insert.disabled = false;
      const clipped = text.length >= MAX_PREVIEW;
      status(clipped
        ? 'المعاينة تعرض بداية النص فقط. اختر منها الجزء اللي تبي تسأل عنه.'
        : image && Number.isFinite(imageConfidence) && imageConfidence < 70
          ? 'قراءة الصورة مب مؤكدة. صحّح النص في المعاينة أو صوّر السؤال عن قرب قبل إضافته.'
          : 'راجع النص وعدّله قبل إضافته. الملف نفسه ما ينرسل للخادم.');
    } catch (error) {
      if (pending === controller) status(errorMessage(error, signal.reason === 'time-limit') +
        ' تقدر تكتب نص السؤال في المعاينة وتضيفه يدوياً.');
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = undefined;
        output.disabled = false;
        insert.disabled = !output.value.trim();
        if (retry) retry.hidden = !pickedImage;
      }
    }
  }
  attach.disabled = false;
  attach.addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    attach.setAttribute('aria-expanded', String(!menu.hidden));
  });
  get('cameraBtn').addEventListener('click', () => camera.click());
  get('fileBtn').addEventListener('click', () => file.click());
  camera.addEventListener('change', event => {const picked = event.target.files?.[0]; if (picked) void read(picked, true);});
  file.addEventListener('change', event => {const picked = event.target.files?.[0]; if (picked) void read(picked, false);});
  remove.addEventListener('click', reset);
  output.addEventListener('input', () => { if (!pending) insert.disabled = !output.value.trim(); });
  retry?.addEventListener('click', () => {
    if (pickedImage && !pending) void read(pickedImage.blob, pickedImage.fromCamera);
  });
  insert.addEventListener('click', () => {
    const combined = combineQuestion(question.value, output.value);
    if (combined === null) {
      status(output.value.trim() ? 'اختصر النص قبل إضافته: السؤال والنص معاً بحد أقصى 6000 حرف.' : 'ما فيه نص تضيفه.');
      return;
    }
    question.value = combined;
    reset();
    status('أضفت النص إلى خانة السؤال. راجعه قبل الضغط على «اسأل المعلّم الذكي».');
    question.focus();
  });
  solve.addEventListener('click', event => {
    if (!blocking) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    status(pending ? 'بعدنا نقرأ المرفق. انتظر أو أزله.' : 'أضف النص اللي راجعته إلى خانة السؤال أو أزل المرفق.');
  }, {capture:true});
  doc.addEventListener('study:clear-attachments', reset);
  return {read,reset};
}

if (typeof document !== 'undefined' && document.getElementById('attachmentReview')) mountAttachments();
