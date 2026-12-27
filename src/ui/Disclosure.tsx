import { useState, type ReactNode } from 'react';
import { Fold } from './Fold';

/** A heading that opens and closes what is under it (instead of <details>, which cannot close smoothly everywhere). */
export function Disclosure({ title, className = '', children }: { title: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`dis ${className}`}>
      <button type="button" className="dis-key" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M9 6l6 6-6 6" />
        </svg>
        {title}
      </button>
      <Fold open={open} keep>
        {children}
      </Fold>
    </div>
  );
}
