// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
export function foldSearchText(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ς/gu, 'σ');
}

export function searchTerms(query: string) {
  return foldSearchText(query).trim().split(/\s+/u).filter(Boolean);
}
