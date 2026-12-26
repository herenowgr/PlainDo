// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import {
  discardVoiceRecording, MicrophoneOff, openMicrophoneSettings, savedVoiceRecordings, startVoiceRecording, useVoiceRecordingSetting,
  releaseVoiceRecording, voiceRecordingAvailable,
} from '../../platform/voiceRecorder.ts';
import type { VoiceRecording } from '../../platform/voiceRecorder.ts';
import { windowsDesktop } from '../../platform/windows.ts';
import { isCovered, useAppLock } from '../app-lock/appLockStore.ts';
import { pausePlayback, playerTime } from './AudioPlayer.tsx';
import './voice-recorder.css';

const holdTime = 500;
const barCount = 24;
const errorText = (failure: unknown) => failure instanceof Error && failure.message ? failure.message : 'The recording operation failed. Try again.';

type NewItemProps = {
  onClick: () => void;
  onPointerDown?: (event: PointerEvent) => void;
  onPointerUp?: () => void;
  onPointerCancel?: () => void;
  onPointerLeave?: () => void;
  onContextMenu?: (event: MouseEvent) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  title?: string;
};

/**
 * Recording from New Item (DS-VOICE-01): hold it, press Shift+Enter on it, or use the control that only screen readers find.
 * `save` puts a finished recording in the Inbox. It returns false when the recording has no sound.
 */
export function useVoiceRecorder({ available, save, saved, onError, recover = true, queued = false }: {
  available: boolean;
  recover?: boolean;
  queued?: boolean;
  save: (name: string) => Promise<boolean>;
  saved: () => void;
  onError: (message: string) => void;
}) {
  const setting = useVoiceRecordingSetting();
  const enabled = available && setting.enabled;
  const [recording, setRecording] = useState<VoiceRecording>();
  const [microphoneOff, setMicrophoneOff] = useState(false);
  const busy = useRef(false);
  const hold = useRef<number>(undefined);
  const held = useRef(false);
  const latestSave = useRef(save);
  latestSave.current = save;

  // A recording stays on this device until it is in the Inbox, so one that was cut short is added now.
  const recovers = recover && available && setting.supported;
  useEffect(() => {
    if (!recovers) return;
    void savedVoiceRecordings().then(async (names) => {
      for (const name of names) await latestSave.current(name);
    }).catch(() => undefined);
  }, [recovers]);
  useEffect(() => () => window.clearTimeout(hold.current), []);

  async function start() {
    if (busy.current) return;
    busy.current = true;
    onError('');
    pausePlayback();
    try { setRecording(await startVoiceRecording()); }
    catch (failure) {
      busy.current = false;
      if (failure instanceof MicrophoneOff) setMicrophoneOff(true);
      else onError(errorText(failure));
    }
  }

  function close() {
    busy.current = false;
    held.current = false;
    if (windowsDesktop && recording) releaseVoiceRecording(recording.name);
    setRecording(undefined);
  }

  function newItem(open: () => void): NewItemProps {
    if (!enabled) return { onClick: open };
    const release = () => window.clearTimeout(hold.current);
    return {
      title: windowsDesktop ? 'Hold to record a voice note (Shift+Enter)' : undefined,
      onPointerDown: (event) => {
        held.current = false;
        if (event.button !== 0 || !event.isPrimary) return;
        release();
        hold.current = window.setTimeout(() => {
          held.current = true;
          if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            try { navigator.vibrate?.(12); } catch { /* not available */ }
          }
          void start();
        }, holdTime);
      },
      onPointerUp: release,
      onPointerCancel: release,
      onPointerLeave: release,
      onContextMenu: (event) => event.preventDefault(),
      onKeyDown: (event) => {
        held.current = false;
        if (event.key !== 'Enter' || !event.shiftKey) return;
        event.preventDefault();
        if (!event.repeat) void start();
      },
      onClick: () => {
        release();
        if (held.current) { held.current = false; return; }
        open();
      },
    };
  }

  return {
    newItem,
    enabled,
    isOpen: !!recording || microphoneOff,
    /** Opened from outside, such as a home screen widget. Does nothing when recording is off. */
    startFromEntry: async () => { if (available && await voiceRecordingAvailable()) await start(); },
    control: enabled && <button type="button" className="voice-record-control" tabIndex={-1} onClick={() => void start()}>Record voice note</button>,
    dialog: recording ? <RecordingDialog recording={recording} save={save} queued={queued} onSaved={() => { close(); saved(); }}
      onClose={(problem) => { close(); if (problem) onError(problem); }} />
      : microphoneOff && <MicrophoneDialog onClose={() => setMicrophoneOff(false)} />,
  };
}

function RecordingDialog({ recording, save, queued, onSaved, onClose }: {
  recording: VoiceRecording;
  save: (name: string) => Promise<boolean>;
  queued: boolean;
  onSaved: () => void;
  onClose: (problem?: string) => void;
}) {
  const [started] = useState(() => performance.now());
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => Array.from({ length: barCount }, () => 0));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const finishing = useRef(false);
  const stopped = useRef(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  const covered = isCovered(useAppLock());

  async function finish() {
    if (finishing.current) return;
    stopped.current = true;
    finishing.current = true;
    setSaving(true);
    setProblem('');
    try {
      await recording.stop();
      if (await save(recording.name)) onSaved();
      else onClose('Nothing was recorded. Check the microphone and try again.');
    } catch (failure) {
      finishing.current = false;
      setSaving(false);
      setProblem(errorText(failure));
    }
  }

  async function discard() {
    if (finishing.current) return;
    stopped.current = true;
    finishing.current = true;
    try {
      await discardVoiceRecording(recording.name);
      onClose();
    } catch (failure) {
      finishing.current = false;
      setProblem(errorText(failure));
    }
  }

  const ended = useRef(finish);
  ended.current = finish;
  useEffect(() => {
    saveButton.current?.focus();
    let timer: number | undefined;
    let active = true;
    const read = async () => {
      if (!active || stopped.current) return;
      try {
        const now = await recording.level();
        if (!active || stopped.current) return;
        if (now.ended) { void ended.current(); return; }
        setSeconds((performance.now() - started) / 1000);
        // Speech is quiet on a linear scale.
        setLevels((shown) => [...shown.slice(1), Math.min(1, Math.sqrt(now.level))]);
      } catch { /* the next reading tries again */ }
      timer = window.setTimeout(() => void read(), 100);
    };
    void read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [recording, started]);
  // App Lock hides the dialog, so the note ends there and is saved.
  useEffect(() => { if (covered) void ended.current(); }, [covered]);

  const failed = !!problem;
  return <CompactDialog busy={saving} title={<><span aria-hidden className={`voice-dot${saving || failed ? ' voice-dot-off' : ''}`} />
    {failed ? 'Recording not saved' : saving ? 'Saving…' : 'Recording'}</>}
    // Leaving the dialog keeps the note. After a failure it waits on this device until PlainDo opens again.
    onCancel={() => failed ? onClose() : void finish()}>
    <div className="voice-recorder" onKeyDownCapture={(event) => {
      // Shift+Enter that is still held down must not press the button that just received the focus.
      if (event.repeat && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); }
    }}>
      <p className="voice-time" role="timer">{playerTime(seconds)}</p>
      <div className="voice-levels" aria-hidden>
        {levels.map((level, index) => <span key={index} style={{ blockSize: `${Math.round(8 + level * 92)}%` }} />)}
      </div>
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="record-controls">
        <button type="button" className="text-button" disabled={saving}
          onClick={() => queued ? onClose('The voice note still needs to sync. Open the main window to finish saving it.') : void discard()}>
          {queued ? 'Close' : 'Discard'}
        </button>
        <button type="button" ref={saveButton} className="primary" disabled={saving} data-android-back={failed ? undefined : ''}
          onClick={() => void finish()}>{failed ? 'Try again' : 'Save to Inbox'}</button>
      </div>
    </div>
  </CompactDialog>;
}

function MicrophoneDialog({ onClose }: { onClose: () => void }) {
  const [problem, setProblem] = useState('');
  return <CompactDialog title="Microphone is off" onCancel={onClose}>
    <p>{windowsDesktop ? 'PlainDo needs the microphone to record. Allow desktop apps to use it in Windows settings.'
      : 'PlainDo needs the microphone to record. Allow it in Android settings.'}</p>
    {problem && <p className="error" role="alert">{problem}</p>}
    <div className="record-controls voice-permission-actions">
      <button type="button" className="text-button" data-android-back onClick={onClose}>Cancel</button>
      <button type="button" className="primary" onClick={() => void openMicrophoneSettings().then(onClose, () =>
        setProblem('The settings could not be opened. Open them from your device.'))}>Open settings</button>
    </div>
  </CompactDialog>;
}
