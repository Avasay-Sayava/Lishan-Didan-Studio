export const NAGHADA_DIACRITICS: Array<{ ch: string; label: string }> = [
  { ch: '+', label: 'Emphatic +' },
  { ch: '∅', label: 'Null radical ∅' },
  { ch: 'ə', label: 'Schwa ə' },
  { ch: 'ā', label: 'Long ā' },
  { ch: 'ē', label: 'Long ē' },
  { ch: 'ī', label: 'Long ī' },
  { ch: 'ō', label: 'Long ō' },
  { ch: 'ū', label: 'Long ū' },
  { ch: 'á', label: 'Stressed á' },
  { ch: 'é', label: 'Stressed é' },
  { ch: 'í', label: 'Stressed í' },
  { ch: 'ó', label: 'Stressed ó' },
  { ch: 'ú', label: 'Stressed ú' },
  { ch: 'š', label: 'sh (š)' },
  { ch: 'č', label: 'ch (č)' },
  { ch: 'ž', label: 'zh (ž)' },
  { ch: 'ṣ', label: 'Emphatic ṣ' },
  { ch: 'ṭ', label: 'Emphatic ṭ' },
  { ch: 'ġ', label: 'gh (ġ)' },
  { ch: 'γ', label: 'gh (γ)' },
  { ch: 'ḥ', label: 'het (ḥ)' },
  { ch: 'ʿ', label: 'ayin (ʿ)' },
  { ch: 'ʾ', label: 'alef (ʾ)' },
];

let lastFocusedEditable: HTMLInputElement | HTMLTextAreaElement | null = null;

export function trackFocusElement(el: EventTarget | null) {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (!el.readOnly && !el.disabled && el.type !== 'file' && el.type !== 'checkbox' && el.type !== 'radio') {
      lastFocusedEditable = el;
    }
  }
}

// Inserts a Naghada character directly at the active caret of ANY React controlled input/textarea without losing focus
export function insertCharacterAtActiveInput(char: string): boolean {
  const active = document.activeElement;
  const el =
    active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      ? active
      : lastFocusedEditable;

  if (!el || !document.body.contains(el) || el.disabled || el.readOnly) {
    return false;
  }

  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const nextVal = el.value.slice(0, start) + char + el.value.slice(end);

  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  const nextCaret = start + char.length;
  try {
    el.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // Some input types ignore selectionRange
  }
  return true;
}
