// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { isCovered, useAppLock } from '../app-lock/appLockStore.ts';

const types: Record<string, string> = {
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac',
};
function audioType(path: string) {
  const extension = /\.([^./]+)$/u.exec(path)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(types, extension) ? types[extension] : undefined;
}
export const isAudioPath = (path: string) => !!audioType(path);

/** The length PlainDo writes at the end of a voice note, such as "(0:14)". It shows before the file is read. */
export function audioLength(description: string) {
  const parts = /\((?:(\d+):)?(\d{1,2}):(\d{2})\)$/u.exec(description);
  return parts ? Number(parts[1] ?? 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3]) : undefined;
}

export function playerTime(seconds: number) {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return minutes < 60 ? `${minutes}:${rest}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${rest}`;
}

let playing: HTMLAudioElement | undefined;
/** Before a recording starts, so it does not record PlainDo itself. */
export const pausePlayback = () => playing?.pause();

/** Plays one audio file of the collection inside PlainDo. It stops when the list closes or App Lock covers the window. */
// @design-system FC-3237
export function AudioPlayer({ path, length, load, openElsewhere }: {
  path: string;
  length?: number;
  load: () => Promise<Blob>;
  openElsewhere?: () => void;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(length);
  const [problem, setProblem] = useState('');
  const audio = useRef<HTMLAudioElement>(undefined);
  const mounted = useRef(false);
  const covered = isCovered(useAppLock());

  function release() {
    const element = audio.current;
    if (!element) return;
    audio.current = undefined;
    element.pause();
    if (playing === element) playing = undefined;
    URL.revokeObjectURL(element.src);
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; release(); };
  }, []);
  useEffect(() => { if (covered) audio.current?.pause(); }, [covered]);

  async function open() {
    const blob = await load();
    if (!mounted.current) return undefined;
    const element = new Audio(URL.createObjectURL(new Blob([blob], { type: audioType(path) })));
    element.onplay = () => {
      if (playing !== element) playing?.pause();
      playing = element;
      setState('playing');
    };
    element.onpause = () => setState('paused');
    element.onended = () => { element.currentTime = 0; setPosition(0); };
    element.ontimeupdate = () => setPosition(element.currentTime);
    element.ondurationchange = () => { if (Number.isFinite(element.duration)) setDuration(element.duration); };
    audio.current = element;
    return element;
  }

  async function toggle() {
    if (state === 'loading') return;
    if (state === 'playing') { audio.current?.pause(); return; }
    setProblem('');
    setState('loading');
    let element = audio.current;
    try { element ??= await open(); }
    catch (failure) {
      if (!mounted.current) return;
      setState('idle');
      setProblem(failure instanceof Error ? failure.message : 'The file could not be accessed. Try again.');
      return;
    }
    if (!element) return;
    if (position && element.currentTime !== position) element.currentTime = position;
    try { await element.play(); }
    catch {
      if (!mounted.current || audio.current !== element) return;
      release();
      setState('idle');
      setProblem('This file could not be played here.');
    }
  }

  const name = path.slice(path.lastIndexOf('/') + 1);
  const started = state === 'playing' || position > 0;
  const idle = state === 'idle' && !problem;
  return <div className="audio-player">
    <button type="button" className="audio-toggle" aria-label={`${state === 'playing' ? 'Pause' : 'Play'} ${name}`} aria-busy={state === 'loading' || undefined}
      data-idle={idle || undefined} onClick={() => void toggle()}>
      {state === 'playing' ? <Pause aria-hidden size={18} fill="currentColor" /> : <Play aria-hidden size={idle ? 16 : 18} fill="currentColor" />}
    </button>
    <input type="range" aria-label={`Position in ${name}`} min={0} max={duration || 1} step={0.1} value={Math.min(position, duration || 1)}
      disabled={!audio.current} aria-valuetext={`${playerTime(position)}${duration ? ` of ${playerTime(duration)}` : ''}`}
      onChange={(event) => {
        const next = Number(event.currentTarget.value);
        if (audio.current) audio.current.currentTime = next;
        setPosition(next);
      }} />
    <span className="audio-time">{state === 'loading' ? 'Loading…' : started ? `${playerTime(position)}${duration ? ` / ${playerTime(duration)}` : ''}` : duration ? playerTime(duration) : ''}</span>
    {problem && <div className="audio-problem">
      <p className="error" role="alert">{problem}</p>
      {openElsewhere && <button type="button" className="text-button" onClick={openElsewhere}>Open in another app</button>}
    </div>}
  </div>;
}
