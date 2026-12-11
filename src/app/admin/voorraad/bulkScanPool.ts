import type { ScanRequest, ScanResponse } from './bulkScan.worker';

/**
 * A small pool of decoder workers. Photos are handed out one at a time per
 * worker, so memory stays at a few decoded images regardless of batch size,
 * and the pool is torn down when the batch is done or cancelled.
 *
 * Nothing here may hang the page: every photo has a time limit, a worker that
 * crashes or is killed by the phone (low memory) is replaced, and the photo
 * comes back as an error instead of the batch waiting forever. Stopping
 * resolves at once.
 */
export interface PoolResult extends ScanResponse { file: File }

const PHOTO_TIMEOUT_MS = 30_000;

export function poolSize() {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  // Phones throttle hard and have little memory: two workers is the sweet spot there.
  const mobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad/i.test(navigator.userAgent);
  return Math.max(1, Math.min(mobile ? 2 : 4, cores - 1));
}

export async function scanPhotos(files: File[], options: {
  maxSide?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onResult: (result: PoolResult) => void;
}) {
  const { maxSide = 4096, signal, timeoutMs = PHOTO_TIMEOUT_MS, onResult } = options;
  const lanes = Math.min(poolSize(), files.length);
  let next = 0;

  async function lane() {
    const spawn = () => new Worker(new URL('./bulkScan.worker.ts', import.meta.url), { type: 'module' });
    let worker = spawn();
    try {
      while (!signal?.aborted && next < files.length) {
        const id = next++;
        const started = performance.now();
        const result = await new Promise<ScanResponse>((resolve) => {
          let done = false;
          const finish = (response: ScanResponse) => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            worker.onmessage = null;
            worker.onerror = null;
            resolve(response);
          };
          // A stuck or crashed worker cannot be trusted with the next photo: replace it.
          const fail = (error: string) => {
            worker.terminate();
            if (!signal?.aborted) worker = spawn();
            finish({ id, hash: '', codes: [], ms: performance.now() - started, error });
          };
          const timer = window.setTimeout(() => fail('Foto kon niet op tijd worden gelezen. Maak een scherpere of kleinere foto.'), timeoutMs);
          const onAbort = () => fail('Gestopt.');
          signal?.addEventListener('abort', onAbort, { once: true });
          worker.onmessage = (event: MessageEvent<ScanResponse>) => finish(event.data);
          worker.onerror = (event) => { event.preventDefault(); fail('De fotolezer is gestopt bij deze foto.'); };
          const request: ScanRequest = { id, file: files[id], maxSide };
          worker.postMessage(request);
        });
        if (signal?.aborted) break;
        onResult({ ...result, file: files[id] });
      }
    } finally {
      worker.terminate();
    }
  }

  await Promise.all(Array.from({ length: lanes }, lane));
}

/** Live frames: the longest side of the grabbed frame, and of a deep pass (see liveScanner). */
export const FRAME_MAX_SIDE = 1024;
const DEEP_MAX_SIDE = 1600;
/** Consecutive frames without a single code before the deep pass is switched on. */
const DEEP_AFTER = 4;

/**
 * The part of the camera image to decode, as a JPEG file: the whole frame, or
 * — with a scan area smaller than the element (`object-fit: cover`) — the part
 * of the video inside it. `store` holds the reused canvas.
 */
export function grabFrame(element: HTMLVideoElement | null, store: { current: HTMLCanvasElement | null },
  scanW = 1, scanH = 1, maxSide = FRAME_MAX_SIDE): Promise<File | null> {
  if (!element || !element.videoWidth || !element.videoHeight || element.readyState < 2) return Promise.resolve(null);
  const videoWidth = element.videoWidth;
  const videoHeight = element.videoHeight;
  const shownWidth = element.clientWidth || videoWidth;
  const shownHeight = element.clientHeight || videoHeight;
  // object-fit: cover: the element shows the centre of the frame at this scale.
  const scale = Math.max(shownWidth / videoWidth, shownHeight / videoHeight);
  const full = scanW >= 1 && scanH >= 1;
  const cropWidth = full ? videoWidth : Math.min(videoWidth, (shownWidth / scale) * scanW);
  const cropHeight = full ? videoHeight : Math.min(videoHeight, (shownHeight / scale) * scanH);
  const out = Math.min(1, maxSide / Math.max(cropWidth, cropHeight));
  const target = store.current ??= document.createElement('canvas');
  target.width = Math.max(1, Math.round(cropWidth * out));
  target.height = Math.max(1, Math.round(cropHeight * out));
  const context = target.getContext('2d');
  if (!context) return Promise.resolve(null);
  context.drawImage(element, (videoWidth - cropWidth) / 2, (videoHeight - cropHeight) / 2, cropWidth, cropHeight, 0, 0, target.width, target.height);
  return new Promise((done) => target.toBlob((blob) => done(blob ? new File([blob], 'frame.jpg', { type: 'image/jpeg' }) : null), 'image/jpeg', 0.85));
}

/**
 * One long-lived decoder worker for the continuous camera count. `scanPhotos`
 * starts fresh workers per batch, which would load and verify the WASM
 * decoder again for every frame; this keeps one worker warm and decodes one
 * frame at a time with the worker's lighter live pass. A second call while a
 * frame is still being read is refused, a stuck or crashed worker is replaced.
 *
 * Decoder tuning knobs for the live pass, all three in this file:
 *   FRAME_MAX_SIDE  cheap pass: frame size that keeps a phone at a few frames
 *                   per second (one binarizer, no rotate, no invert).
 *   DEEP_AFTER      consecutive empty frames before the deep pass starts. Low
 *                   means a sluggish phone reaches it sooner; raise it if
 *                   scanning feels slow between labels.
 *   DEEP_MAX_SIDE   deep pass: a sharper frame, plus inverted codes and a
 *                   second binarizer in the worker. Roughly twice the time per
 *                   frame, so it is only used while nothing is being read and
 *                   drops away the moment a code comes back.
 * `maxSide()` is the size the caller should grab the next frame at.
 */
export function liveScanner(options: { maxSide?: number; timeoutMs?: number } = {}) {
  const { maxSide = FRAME_MAX_SIDE, timeoutMs = 15_000 } = options;
  let blind = 0;
  const deep = () => blind >= DEEP_AFTER;
  const spawn = () => new Worker(new URL('./bulkScan.worker.ts', import.meta.url), { type: 'module' });
  let worker: Worker | null = null;
  let busy = false;
  let closed = false;
  let next = 0;
  let stopPending: (() => void) | null = null;

  function scan(file: File): Promise<ScanResponse> {
    if (closed) return Promise.resolve({ id: -1, hash: '', codes: [], ms: 0, error: 'Gestopt.' });
    if (busy) return Promise.resolve({ id: -1, hash: '', codes: [], ms: 0, error: 'Vorig beeld wordt nog gelezen.' });
    busy = true;
    worker ??= spawn();
    const current = worker;
    const id = next++;
    const started = performance.now();
    return new Promise<ScanResponse>((resolve) => {
      let done = false;
      const finish = (response: ScanResponse) => {
        if (done) return;
        done = true;
        busy = false;
        if (!response.error) blind = response.codes.length ? 0 : blind + 1;
        stopPending = null;
        window.clearTimeout(timer);
        current.onmessage = null;
        current.onerror = null;
        resolve(response);
      };
      const fail = (error: string) => {
        current.terminate();
        if (worker === current) worker = null;
        finish({ id, hash: '', codes: [], ms: performance.now() - started, error });
      };
      const timer = window.setTimeout(() => fail('Beeld kon niet op tijd worden gelezen.'), timeoutMs);
      stopPending = () => fail('Gestopt.');
      current.onmessage = (event: MessageEvent<ScanResponse>) => finish(event.data);
      current.onerror = (event) => { event.preventDefault(); fail('De codelezer is gestopt.'); };
      const request: ScanRequest = { id, file, maxSide: deep() ? DEEP_MAX_SIDE : maxSide, live: true, deep: deep() };
      current.postMessage(request);
    });
  }

  function close() {
    closed = true;
    stopPending?.();
    worker?.terminate();
    worker = null;
  }

  return { scan, close, maxSide: () => (deep() ? DEEP_MAX_SIDE : maxSide) };
}
