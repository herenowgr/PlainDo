// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import type { CSSProperties } from 'react';

export function eventGridColor(color: string | undefined): CSSProperties {
  const hex = color?.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})(?:[\da-f]{2})?$/iu);
  if (!hex) return {};
  const [red, green, blue] = hex.slice(1).map((part) => {
    const channel = Number.parseInt(part, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return {
    '--event-color': hex[0].slice(0, 7),
    '--event-ink': luminance >= 0.179 ? '#000' : '#fff',
  } as CSSProperties;
}
