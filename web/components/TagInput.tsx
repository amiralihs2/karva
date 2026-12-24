import { useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';

export function TagInput({ id, values, onChange, placeholder, max = 8, describedBy }: { id: string; values: string[]; onChange: (values: string[]) => void; placeholder: string; max?: number; describedBy?: string }) {
  const [text, setText] = useState('');
  const full = values.length >= max;
  const add = (raw: string) => {
    const next = [...values];
    for (const part of raw.split(',').map(value => value.trim().slice(0, 100)).filter(Boolean)) {
      if (next.length < max && !next.some(value => value.toLowerCase() === part.toLowerCase())) next.push(part);
    }
    if (next.length !== values.length) onChange(next);
    setText('');
  };
  const handleKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && text.trim()) { event.preventDefault(); add(text); }
    if (event.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
  };
  return <div className="tag-input">
    {values.map(value => <span className="tag" key={value}>{value}<button type="button" aria-label={`Remove ${value}`} onClick={() => onChange(values.filter(item => item !== value))}><X /></button></span>)}
    <input id={id} value={text} disabled={full} aria-describedby={describedBy} placeholder={full ? `Maximum of ${max} reached` : placeholder} onChange={event => { if (event.target.value.includes(',')) add(event.target.value); else setText(event.target.value); }} onKeyDown={handleKeys} onBlur={() => { if (text.trim()) add(text); }} />
  </div>;
}
