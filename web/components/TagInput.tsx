import type { KeyboardEvent } from 'react';
import { X } from 'lucide-react';

const maxTags = 8;
/** Adds typed text to a tag list, splitting on commas and ignoring repeats. */
export function addTags(values: string[], text: string) {
  const next = [...values];
  for (const part of text.split(',').map(value => value.trim().slice(0, 100)).filter(Boolean)) {
    if (next.length < maxTags && !next.some(value => value.toLowerCase() === part.toLowerCase())) next.push(part);
  }
  return next;
}

/** The unfinished text stays with the form, which adds it on save. Adding it on blur would move the button being clicked. */
export function TagInput({ id, values, text, onChange, placeholder, describedBy }: { id: string; values: string[]; text: string; onChange: (values: string[], text: string) => void; placeholder: string; describedBy?: string }) {
  const full = values.length >= maxTags;
  const handleKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && text.trim()) { event.preventDefault(); onChange(addTags(values, text), ''); }
    if (event.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1), '');
  };
  return <div className="tag-input">
    {values.map(value => <span className="tag" key={value}>{value}<button type="button" aria-label={`Remove ${value}`} onClick={() => { onChange(values.filter(item => item !== value), text); document.getElementById(id)?.focus(); }}><X /></button></span>)}
    <input id={id} value={text} readOnly={full} aria-describedby={describedBy} placeholder={full ? `Maximum of ${maxTags} reached` : placeholder} onChange={event => { const next = event.target.value; if (next.includes(',')) onChange(addTags(values, next), ''); else onChange(values, next); }} onKeyDown={handleKeys} />
  </div>;
}
