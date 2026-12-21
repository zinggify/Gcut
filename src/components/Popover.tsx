import { useEffect, useRef, useState, type ReactNode } from 'react';

interface Props {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  shortcut?: string;
}

export function Popover({ label, trigger, children, className = '', disabled, shortcut }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const closeOutside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); }
      if (e.key === shortcut && !(e.target instanceof HTMLInputElement)) setOpen(v => !v);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', key);
    };
  }, [shortcut, open]);
  return <div ref={ref} className={'popover ' + className}>
    <button className="trigger" title={label} aria-label={label} aria-expanded={open}
      disabled={disabled} onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <section className="pop-content" aria-label={label}
      onClick={e => { if ((e.target as Element).closest('[data-close]')) setOpen(false); }}>
      {children}
    </section>}
  </div>;
}
