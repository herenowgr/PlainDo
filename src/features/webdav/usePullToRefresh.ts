// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import { useEffect, useRef, useState } from 'react';

const directionThreshold = 12;
const refreshThreshold = 72;
type Gesture = 'pulling' | 'ready' | null;

export function usePullToRefresh(enabled: boolean, surface: string | null, refresh: () => void, scrollSelector = '.page-content') {
  const marker = useRef<HTMLSpanElement>(null);
  const callback = useRef(refresh);
  const [gesture, setGesture] = useState<Gesture>(null);
  callback.current = refresh;

  useEffect(() => {
    const scrollArea = marker.current?.closest<HTMLElement>(scrollSelector);
    setGesture(null);
    if (!enabled || !scrollArea) return;

    const isScrolled = () => scrollArea.scrollTop > 0;

    let start: { id: number; x: number; y: number } | undefined;
    let pulling = false;
    let ready = false;

    function cancel() {
      start = undefined;
      pulling = false;
      ready = false;
      setGesture(null);
    }

    function begin(event: TouchEvent) {
      cancel();
      if (event.touches.length !== 1 || isScrolled()) return;
      if (event.target instanceof Element) {
        const dialog = event.target.closest('dialog');
        if (dialog && dialog !== scrollArea) return;
        if (event.target.closest('details, input, select, textarea, [contenteditable], [data-calendar-drag-source]')) return;
      }
      const { identifier: id, clientX: x, clientY: y } = event.touches[0];
      start = { id, x, y };
    }

    function move(event: TouchEvent) {
      if (!start) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch.identifier !== start.id || isScrolled()) {
        cancel();
        return;
      }
      const dx = Math.abs(touch.clientX - start.x);
      const dy = touch.clientY - start.y;
      if (!pulling && Math.max(dx, Math.abs(dy)) < directionThreshold) return;
      if (!pulling && dy <= dx) {
        cancel();
        return;
      }
      if (event.cancelable) event.preventDefault();
      pulling = true;
      ready = dy >= refreshThreshold;
      setGesture(ready ? 'ready' : dy >= directionThreshold ? 'pulling' : null);
    }

    function end(event: TouchEvent) {
      const complete = ready && event.touches.length === 0;
      if (pulling && event.cancelable) event.preventDefault();
      cancel();
      if (complete) callback.current();
    }

    scrollArea.addEventListener('touchstart', begin, { passive: true });
    scrollArea.addEventListener('touchmove', move, { passive: false });
    scrollArea.addEventListener('touchend', end, { passive: false });
    scrollArea.addEventListener('touchcancel', cancel);
    return () => {
      scrollArea.removeEventListener('touchstart', begin);
      scrollArea.removeEventListener('touchmove', move);
      scrollArea.removeEventListener('touchend', end);
      scrollArea.removeEventListener('touchcancel', cancel);
    };
  }, [enabled, surface, scrollSelector]);

  return { marker, gesture };
}
