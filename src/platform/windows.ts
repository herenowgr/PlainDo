// SPDX-License-Identifier: MIT
export const windowsDesktop = import.meta.env?.TAURI_ENV_PLATFORM === 'windows' || import.meta.env?.MODE === 'windows';
