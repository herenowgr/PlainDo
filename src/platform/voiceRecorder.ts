// SPDX-License-Identifier: MIT
import { playbackBlob } from './playback.ts';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useSyncExternalStore } from 'react';
import { desktopAdapter, isDesktop } from './windows.ts';

const failed = 'The recording operation failed. Try again.';

async function native<T>(payload: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>('voice_recorder_native', { payload }); }
  catch (error) { throw new Error(typeof error === 'string' && error ? error : failed); }
}

/** One recording in progress. Its file grows on this device while it runs. */
export type VoiceRecording = {
  name: string;
  /** The loudness now, from 0 to 1. `ended` is true once the recording stopped by itself. */
  level: () => Promise<{ level: number; ended: boolean }>;
  /** Ends the recording and finishes its file. Safe to call again. */
  stop: () => Promise<void>;
  preview?: () => Promise<Blob>;
};

/** The microphone is missing, or the system does not allow PlainDo to use it. */
export class MicrophoneOff extends Error {}

let active: VoiceRecording | undefined;
const recordingLock = 'plaindo-voice-recording';
let releaseRecording: (() => void) | undefined;

export function releaseVoiceRecording(name: string) {
  if (active?.name !== name) return;
  active = undefined;
  releaseRecording?.();
  releaseRecording = undefined;
}

export async function startVoiceRecording(): Promise<VoiceRecording> {
  const previous = active;
  if (previous) {
    await previous.stop();
    releaseVoiceRecording(previous.name);
  }
  if (!isDesktop) return active = await startOnAndroid();
  if (!desktopAdapter?.recorder) throw new Error(failed);
  // Both Windows views use the same origin. Destruction of either view also releases its lock.
  const release = await new Promise<() => void>((resolve, reject) => {
    void navigator.locks.request(recordingLock, { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error('A voice recording is already open in PlainDo.');
      return new Promise<void>((unlock) => resolve(unlock));
    }).catch(reject);
  });
  let recording: VoiceRecording;
  try { recording = await startInWebView(); }
  catch (error) { release(); throw error; }
  releaseRecording = release;
  active = recording;
  return recording;
}

async function startOnAndroid(): Promise<VoiceRecording> {
  const { name, denied } = await native<{ name?: string; denied?: boolean }>({ action: 'start' });
  if (denied || !name) throw new MicrophoneOff();
  let stop: Promise<void> | undefined;
  return {
    name,
    level: () => native<{ level: number; ended: boolean }>({ action: 'level' }),
    stop: () => stop ??= native<void>({ action: 'stop' }).catch(error => { stop = undefined; throw error; }),
    preview: () => playbackBlob(offset => native({ action: 'preview', name, offset })),
  };
}

function base64(bytes: Uint8Array) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) text += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(text);
}

async function startInWebView(): Promise<VoiceRecording> {
  const { MediaStreamAudioTrackSource, OggOutputFormat, Output, StreamTarget } = await import('mediabunny');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    const reason = error instanceof DOMException ? error.name : '';
    if (reason === 'NotAllowedError' || reason === 'SecurityError') throw new MicrophoneOff();
    throw new Error(reason === 'NotFoundError' ? 'No microphone was found. Connect one and try again.'
      : 'Recording could not start. Another app may be using the microphone.');
  }
  const name = `${Date.now()}_${crypto.randomUUID()}`;
  const track = stream.getAudioTracks()[0];
  const context = new AudioContext();
  let ended = false;
  let problem: unknown;
  const fail = (error: unknown) => { ended = true; problem ??= error; };
  track.addEventListener('ended', () => { ended = true; });
  const release = () => {
    track.stop();
    void context.close().catch(() => undefined);
  };
  try {
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const output = new Output({
      format: new OggOutputFormat(),
      target: new StreamTarget(new WritableStream({
        write: ({ data, position }) => native<void>({ action: 'write', name, position, data: base64(data) }),
      })),
    });
    const source = new MediaStreamAudioTrackSource(track, { codec: 'opus', bitrate: 32_000 });
    source.errorPromise.catch(fail);
    output.addAudioTrack(source);
    await output.start();
    let stopping: Promise<void> | undefined;
    return {
      name,
      level: async () => {
        analyser.getFloatTimeDomainData(samples);
        return { level: samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0), ended };
      },
      stop: () => stopping ??= (async () => {
        ended = true;
        // What reached the file stays there, also when the disk is full.
        try { if (problem) await output.cancel(); else await output.finalize(); }
        catch { /* the parts written so far are kept */ }
        finally { release(); }
      })(),
    };
  } catch (error) {
    release();
    throw error;
  }
}

/** Recordings that are not in the Inbox yet, oldest first. A recording in progress ends. */
export async function savedVoiceRecordings(): Promise<string[]> {
  if (isDesktop && !desktopAdapter?.recorder) return [];
  if (isDesktop) return navigator.locks.request(recordingLock, { ifAvailable: true }, async (lock) =>
    lock ? (await native<{ names: string[] }>({ action: 'list' })).names : []);
  await active?.stop();
  active = undefined;
  return (await native<{ names: string[] }>({ action: 'list' })).names;
}

export async function discardVoiceRecording(name: string) {
  if (active?.name === name) {
    await active.stop();
    if (!isDesktop) releaseVoiceRecording(name);
  }
  try { await native<void>({ action: 'discard', name }); }
  finally { if (isDesktop) releaseVoiceRecording(name); }
}

/** Copies a finished recording to the files waiting for the collection, and returns the end of its file. */
export async function stageVoiceRecording(name: string, account: { endpoint: string; username: string }) {
  const { tail } = await native<{ tail: string }>({ action: 'stage', name, url: account.endpoint, account: account.username });
  return Uint8Array.from(atob(tail), (character) => character.charCodeAt(0));
}

export const openMicrophoneSettings = () => native<void>({ action: 'settings' });

const settingKey = 'plaindo.voiceRecording';
const listeners = new Set<() => void>();
let supported = !!desktopAdapter?.recorder && isTauri();
let supportRead = false;
let off: boolean | undefined;

function notify() { for (const listener of listeners) listener(); }

function isOff() {
  if (off === undefined) {
    try { off = localStorage.getItem(settingKey) === 'off'; }
    catch { off = false; }
  }
  return off;
}

/** Saves the choice here and, on Android, where the home screen widgets can read it. */
export async function saveVoiceRecordingSetting(enabled: boolean) {
  if (!isDesktop) await native<void>({ action: 'enable', enabled });
  if (enabled) localStorage.removeItem(settingKey);
  else localStorage.setItem(settingKey, 'off');
  off = !enabled;
  notify();
}

async function readSupport() {
  if (supportRead || isDesktop || !isTauri()) return;
  supportRead = true;
  try {
    supported = (await native<{ supported: boolean }>({ action: 'support' })).supported;
    notify();
  } catch { supportRead = false; }
}

export async function readVoiceRecordingSetting() {
  await readSupport();
  return { supported, enabled: !isOff() };
}

function watch(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** `supported` is false in the web preview and before Android 10. */
export function useVoiceRecordingSetting() {
  useEffect(() => { void readSupport(); }, []);
  const available = useSyncExternalStore(watch, () => supported);
  const disabled = useSyncExternalStore(watch, isOff);
  return { supported: available, enabled: available && !disabled };
}

/** Whether a recording may start now: the device can record and the setting is on. */
export async function voiceRecordingAvailable() {
  await readSupport();
  return supported && !isOff();
}
