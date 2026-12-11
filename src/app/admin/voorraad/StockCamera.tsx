'use client';

import { useEffect, useRef, useState } from 'react';
import { Flashlight, Pause, Play } from 'lucide-react';
import type { DecodedCode } from '@/lib/stockBulkCount';
import styles from './keyforcars.module.css';
import { usePreviewLanguage } from '../PreviewLanguage';

type Pool = typeof import('./bulkScanPool');
/** Between decoded frames: the decoder itself takes most of the time. */
const FRAME_PAUSE_MS = 60;
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/**
 * The camera dialog, in two jobs:
 *
 *  - `onCodes` given (scanning): every camera frame is decoded until a frame
 *    the caller accepts comes back, the same loop the continuous count uses.
 *    One photo of a blurred or still-focusing label decodes to nothing, so a
 *    single shot made scanning feel broken; a stream retries a few times a
 *    second and reads the first frame that is sharp enough.
 *  - no `onCodes` (the evidence photo): the camera only waits for "Foto maken".
 *
 * `onPhoto` keeps its meaning in both: the picture the person took, or chose
 * from the phone. It stays the fallback for a device that gives no usable
 * stream (no HTTPS, no permission, camera busy).
 */
export default function StockCamera({ onPhoto, onClose, onCodes }: {
  onPhoto: (file: File) => void;
  onClose: () => void;
  /**
   * Called per decoded frame. True accepts these codes and stops the camera,
   * false keeps scanning, and a string keeps scanning with that message shown
   * (a barcode that was read but cannot be believed).
   */
  onCodes?: (codes: DecodedCode[]) => boolean | string;
}) {
  const { t } = usePreviewLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const scanner = useRef<ReturnType<Pool['liveScanner']> | null>(null);
  const grab = useRef<Pool['grabFrame'] | null>(null);
  const generation = useRef(0);
  const active = useRef(false);
  const accept = useRef(onCodes);
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [torch, setTorch] = useState({ supported: false, on: false });
  const [message, setMessage] = useState('Camera openen…');

  useEffect(() => { accept.current = onCodes; }, [onCodes]);

  useEffect(() => {
    const modal = dialog.current;
    const decoder = scanner;
    modal?.showModal();
    active.current = true;
    queueMicrotask(() => { if (active.current) void start(); });
    return () => {
      active.current = false;
      stop();
      decoder.current?.close();
      decoder.current = null;
      modal?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open once, close on unmount
  }, []);

  /** Ends the scan loop (a new generation) and turns the camera off. */
  function stop() {
    generation.current++;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }

  async function start() {
    const run = ++generation.current;
    setPaused(false);
    setMessage('Camera openen…');
    if (!navigator.mediaDevices?.getUserMedia) {
      setMessage('Livecamera vereist HTTPS. Gebruik de telefooncamera of kies een foto.');
      return;
    }
    let opened: MediaStream | undefined;
    try {
      opened = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
      });
      if (run !== generation.current || !video.current) {
        opened.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = opened;
      video.current.srcObject = opened;
      await video.current.play();
      const track = opened.getVideoTracks()[0];
      const capabilities = typeof track?.getCapabilities === 'function' ? track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean } : undefined;
      setTorch({ supported: Boolean(capabilities?.torch), on: false });
      setReady(true);
      setMessage(accept.current ? 'Houd de code in het beeld.' : '');
      if (accept.current) void loop(run);
    } catch (error) {
      opened?.getTracks().forEach((track) => track.stop());
      if (stream.current === opened) stream.current = null;
      if (run !== generation.current) return;
      setMessage(error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Sta cameratoegang toe in je browser of kies een foto.'
        : 'De camera is niet beschikbaar. Kies een foto.');
    }
  }

  /** One frame at a time: grab, decode, offer. Stops when `run` is no longer current. */
  async function loop(run: number) {
    if (!grab.current || !scanner.current) {
      const { grabFrame, liveScanner } = await import('./bulkScanPool');
      grab.current ??= grabFrame;
      scanner.current ??= liveScanner();
    }
    let failures = 0;
    while (run === generation.current) {
      // The video is shown whole (object-fit: contain), so the whole frame is decoded.
      const file = await grab.current(video.current, canvas, 1, 1, scanner.current!.maxSide());
      if (run !== generation.current) break;
      if (!file) { await wait(200); continue; }
      const result = await scanner.current!.scan(file);
      if (run !== generation.current) break;
      if (result.error) {
        failures++;
        if (failures === 3) setMessage(`Codes lezen lukt niet: ${result.error}. Maak een foto.`);
        await wait(300);
        continue;
      }
      const verdict = result.codes.length ? accept.current?.(result.codes) : false;
      if (verdict === true) {
        stop(); // the caller closes the dialog; don't read another frame in the meantime
        return;
      }
      if (typeof verdict === 'string') setMessage(verdict);
      await wait(FRAME_PAUSE_MS);
    }
  }

  async function toggleTorch() {
    const track = stream.current?.getVideoTracks()[0];
    if (!track) return;
    const on = !torch.on;
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      setTorch({ supported: true, on });
    } catch {
      setTorch({ supported: false, on: false });
    }
  }

  function capture() {
    const frame = video.current;
    if (!frame?.videoWidth || !frame.videoHeight || capturing) return;
    const canvas = document.createElement('canvas');
    canvas.width = frame.videoWidth;
    canvas.height = frame.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    setCapturing(true);
    context.drawImage(frame, 0, 0);
    canvas.toBlob((blob) => {
      if (!active.current) return;
      if (blob) onPhoto(new File([blob], `keyforcars-${Date.now()}.jpg`, { type: 'image/jpeg' }));
      else { setCapturing(false); setMessage('Foto maken mislukt. Probeer het opnieuw.'); }
    }, 'image/jpeg', .92);
  }

  return (
    <dialog ref={dialog} className={styles.camera} aria-labelledby="stock-camera-title" onCancel={onClose}>
      <h2 id="stock-camera-title">{t(onCodes ? 'Code scannen' : 'Camera')}</h2>
      <video ref={video} muted playsInline autoPlay hidden={!ready} aria-label={t('Camerabeeld')}
        onCanPlay={() => { setReady(true); if (!accept.current) setMessage(''); }} />
      <p role="status" hidden={!message}>{t(message)}</p>
      <input ref={filePicker} type="file" accept="image/*" capture="environment" hidden onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) onPhoto(file);
      }} />
      <div className={styles.labelActions}>
        <button type="button" className={styles.secondary} onClick={onClose}>{t("Sluiten")}</button>
        {torch.supported && !paused && <button type="button" className={styles.secondary} aria-pressed={torch.on} onClick={() => void toggleTorch()}>
          <Flashlight size={16} aria-hidden="true" /> {t('Zaklamp')}
        </button>}
        {onCodes && ready && (paused
          ? <button type="button" className={styles.secondary} onClick={() => void start()}><Play size={16} aria-hidden="true" /> {t('Verder')}</button>
          : <button type="button" className={styles.secondary} onClick={() => { stop(); setPaused(true); setMessage('Gepauzeerd.'); }}><Pause size={16} aria-hidden="true" /> {t('Pauze')}</button>)}
        <button type="button" className={styles.secondary} onClick={() => filePicker.current?.click()}>{t("Telefooncamera / foto kiezen")}</button>
        <button type="button" className={styles.primary} disabled={!ready || paused || capturing} onClick={capture}>{t("Foto maken")}</button>
      </div>
    </dialog>
  );
}
