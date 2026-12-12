/** Runs OCR in the browser worker. The CDN receives only asset GETs, never attachment data. */
export const IMAGE_EXTENSIONS = Object.freeze([
  'jpg', 'jpeg', 'jfif', 'png', 'webp', 'bmp', 'gif', 'avif', 'heic', 'heif', 'tif', 'tiff', 'ico',
]);
export const IMAGE_MIME_TYPES = Object.freeze([
  'image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/x-ms-bmp', 'image/gif',
  'image/avif', 'image/heic', 'image/heif', 'image/tiff', 'image/x-icon', 'image/vnd.microsoft.icon',
]);
const CDN = 'https://cdn.jsdelivr.net/npm';
const ENGINE = CDN + '/tesseract.js@7.0.0/dist';
const SCRIPT_SRI = 'sha384-2BQ3U3OdKOb0Uczxqr41I9UvZkzr4V9Hv8uSzMMZAlmhsFClvdZX5wi5fDCzG+tM';
const CORE = CDN + '/tesseract.js-core@7.0.0';
const MODEL_PATH = 'https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@4.1.0';
const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const MAX_DECODE_PIXELS = 72_000_000;
const MAX_OCR_PIXELS = 3_600_000;
const MAX_OCR_SIDE = 2560;
const TIMEOUT_MS = 90_000;

function problem(code, cause) {
  const error = new Error(code, cause ? {cause} : undefined);
  error.code = code;
  return error;
}

let scriptReady;
function loadScript() {
  if (!scriptReady) {
    scriptReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = ENGINE + '/tesseract.min.js';
      script.crossOrigin = 'anonymous';
      script.referrerPolicy = 'no-referrer';
      script.integrity = SCRIPT_SRI;
      const timer = setTimeout(() => fail(), 20_000);
      function fail() {
        clearTimeout(timer);
        script.remove();
        reject(problem('ocr-engine-unavailable'));
      }
      script.onload = () => {
        clearTimeout(timer);
        if (typeof globalThis.Tesseract?.createWorker === 'function') resolve(globalThis.Tesseract);
        else fail();
      };
      script.onerror = fail;
      document.head.append(script);
    }).catch((error) => {
      scriptReady = undefined;
      throw error;
    });
  }
  return scriptReady;
}

/** Verify common raster magic bytes before asking the browser to decode an untrusted file. */
export function rasterType(bytes) {
  const has = (at, ...expected) => expected.every((value, i) => bytes[at + i] === value);
  const at = (offset, length) => [...bytes.slice(offset, offset + length)].map(x => String.fromCharCode(x)).join('');
  if (has(0, 255, 216, 255)) return 'image/jpeg';
  if (has(0, 137, 80, 78, 71, 13, 10, 26, 10)) return 'image/png';
  if (at(0, 4) === 'RIFF' && at(8, 4) === 'WEBP') return 'image/webp';
  if (['GIF87a', 'GIF89a'].includes(at(0, 6))) return 'image/gif';
  if (at(0, 2) === 'BM') return 'image/bmp';
  if (has(0, 73, 73, 42, 0) || has(0, 77, 77, 0, 42)) return 'image/tiff';
  if (has(0, 0, 0, 1, 0)) return 'image/x-icon';
  if (at(4, 4) === 'ftyp') {
    const brands = [at(8, 4)];
    for (let start = 16; start + 4 <= bytes.length; start += 4) brands.push(at(start, 4));
    if (brands.some(brand => brand === 'avif' || brand === 'avis')) return 'image/avif';
    if (brands.some(brand => ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand))) return 'image/heic';
  }
  return null;
}

// Preflight common raster dimensions before creating an Image. Other browser
// formats get the same guard as soon as the browser exposes natural dimensions.
export function rasterDimensions(bytes, mime) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.length;
  if (mime === 'image/png' && n >= 24) return [v.getUint32(16), v.getUint32(20)];
  if (mime === 'image/gif' && n >= 10) return [v.getUint16(6, true), v.getUint16(8, true)];
  if (mime === 'image/bmp' && n >= 26 && v.getUint32(14, true) >= 40) {
    return [v.getInt32(18, true), Math.abs(v.getInt32(22, true))];
  }
  if (mime === 'image/webp' && n >= 30 && v.getUint32(12) === 0x56503858) {
    const dimension = (start) => 1 + bytes[start] + 256 * bytes[start + 1] + 65536 * bytes[start + 2];
    return [dimension(24), dimension(27)];
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i + 9 < n && bytes[i] === 255) {
      while (i + 1 < n && bytes[i + 1] === 255) i += 1;
      const tag = bytes[i + 1];
      if (tag === 0xDA || tag === 0xD9 || i + 3 >= n) break;
      const size = v.getUint16(i + 2);
      if (size < 2) break;
      if (tag >= 0xC0 && tag <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(tag) && size >= 7 && i + 8 < n) {
        return [v.getUint16(i + 7), v.getUint16(i + 5)];
      }
      i += 2 + size;
    }
  }
  return null;
}

export function imageOcrSize(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width * height > MAX_DECODE_PIXELS) {
    throw problem('image-dimensions');
  }
  const scale = Math.min(1, MAX_OCR_SIDE / Math.max(width, height), Math.sqrt(MAX_OCR_PIXELS / (width * height)));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}

async function toPng(file, mime, signal) {
  const url = URL.createObjectURL(file.type === mime ? file : file.slice(0, file.size, mime));
  const img = new Image();
  let canvas;
  try {
    await new Promise((resolve, reject) => {
      function cancel() { clean(); img.removeAttribute('src'); reject(signal.reason); }
      function clean() { signal.removeEventListener('abort', cancel); img.onload = img.onerror = null; }
      img.onload = () => { clean(); resolve(); };
      img.onerror = () => { clean(); reject(problem('image-decode')); };
      signal.addEventListener('abort', cancel, {once: true});
      if (signal.aborted) cancel();
      else img.src = url;
    });
    if (signal.aborted) throw signal.reason;
    const [width, height] = imageOcrSize(img.naturalWidth, img.naturalHeight);
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', {alpha: false});
    if (!ctx) throw problem('image-decode');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(problem('image-decode')), 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
    if (canvas) canvas.width = canvas.height = 1;
  }
}

export function makeImageExtractor({getEngine = loadScript, normalize = toPng,
  timeoutMs = TIMEOUT_MS} = {}) {
  return async function extract(file, {signal, onProgress, onConfidence, language} = {}) {
    if (signal?.aborted) throw problem('ocr-aborted');
    if (!file || typeof file.slice !== 'function' || !Number.isFinite(file.size) || file.size < 1) {
      throw problem('image-empty');
    }
    if (file.size > MAX_INPUT_BYTES) throw problem('image-too-large');
    const controller = new AbortController();
    let worker;
    let reportError;
    function cancel() { controller.abort(problem('ocr-aborted')); }
    function progress(value, phase) {
      try { onProgress?.(Math.max(0, Math.min(1, Number(value) || 0)), phase); } catch { /* UI hooks are optional */ }
    }
    function terminate(value) { Promise.resolve().then(() => value?.terminate()).catch(() => {}); }
    signal?.addEventListener('abort', cancel, {once: true});
    const timer = setTimeout(() => controller.abort(problem('ocr-timeout')), timeoutMs);
    const stopped = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {once: true});
      reportError = reject;
    });
    if (signal?.aborted) cancel();
    try {
      return await Promise.race([stopped, (async () => {
        const header = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
        const mime = rasterType(header.slice(0, 64));
        if (!mime) throw problem('image-format');
        const dimensions = rasterDimensions(header, mime);
        if (dimensions) imageOcrSize(...dimensions);
        if (controller.signal.aborted) throw controller.signal.reason;
        const png = await normalize(file, mime, controller.signal);
        if (controller.signal.aborted) throw controller.signal.reason;
        progress(0.05, 'loading');
        let engine;
        try {
          engine = await getEngine();
        } catch (error) {
          throw controller.signal.aborted ? controller.signal.reason : problem('ocr-engine-unavailable', error);
        }
        if (controller.signal.aborted) throw controller.signal.reason;
        const languages = language === 'ar' ? ['ara'] : language === 'en' ? ['eng'] : ['ara', 'eng'];
        const created = await engine.createWorker(languages, 1, {
          workerPath: ENGINE + '/worker.min.js',
          corePath: CORE,
          langPath: MODEL_PATH,
          gzip: false,
          cachePath: 'smart-study-ocr-lang-v1',
          errorHandler: (error) => reportError(problem('ocr-engine-unavailable', error)),
          logger: ({status, progress: value}) => {
            if (controller.signal.aborted) return;
            if (status === 'recognizing text') progress(0.35 + 0.64 * (Number(value) || 0), 'recognizing');
            else progress(0.12 + 0.18 * (Number(value) || 0), 'loading');
          },
        });
        if (controller.signal.aborted) {
          terminate(created);
          throw controller.signal.reason;
        }
        worker = created;
        await worker.setParameters?.({tessedit_pageseg_mode: '3'});
        const result = await worker.recognize(png);
        const read = data => ({
          text: data?.text?.replace(/\u0000/g, '')?.trim() ?? '',
          confidence: Number.isFinite(data?.confidence) ? data.confidence : undefined,
        });
        let best = read(result?.data);
        if (!best.text || (best.confidence !== undefined && best.confidence < 72)) {
          try {
            // Sparse mode finds isolated text in a photo with lots of background.
            await worker.setParameters?.({tessedit_pageseg_mode: '11'});
            const alternative = read((await worker.recognize(png))?.data);
            if (alternative.text && (!best.text ||
                (alternative.text.length >= best.text.length * 0.8 &&
                 alternative.confidence > best.confidence + 5))) best = alternative;
          } catch (error) {
            if (!best.text || controller.signal.aborted) throw error;
          }
        }
        if (controller.signal.aborted) throw controller.signal.reason;
        if (!best.text) throw problem('ocr-no-text');
        if (best.confidence !== undefined) { try { onConfidence?.(best.confidence); } catch {} }
        progress(1, 'done');
        return best.text;
      })()]);
    } catch (error) {
      if (error?.code) throw error;
      throw problem('ocr-engine-unavailable', error);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (!controller.signal.aborted) controller.abort(problem('ocr-aborted'));
      terminate(worker);
    }
  };
}

export const extractImageText = makeImageExtractor();
