// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
export const windowsDesktop = import.meta.env?.TAURI_ENV_PLATFORM === 'windows' || import.meta.env?.MODE === 'windows';
