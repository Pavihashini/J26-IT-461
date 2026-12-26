import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Used by the dish card on small screens and by "Check recent use": a dialog that closes with the X or Escape, keeps focus inside and gives it back afterwards.
export default function Dialog({ ariaLabel, onClose, children, wide = false }) {
  const ref = useRef(null);
  const opener = useRef(document.activeElement);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const node = ref.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!node.contains(document.activeElement)) (node.querySelector(FOCUSABLE) || node).focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...node.querySelectorAll(FOCUSABLE)].filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) { event.preventDefault(); node.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!node.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      const target = opener.current;
      if (target && document.contains(target) && typeof target.focus === 'function') target.focus();
    };
  }, []);

  return <div className="fc-backdrop">
    <div ref={ref} className={`fc-dialog${wide ? ' is-wide' : ''}`} role="dialog" aria-modal="true" aria-label={ariaLabel} tabIndex={-1}>
      <div className="fc-dialog-head"><button type="button" className="fc-x" onClick={onClose} aria-label="Close"><X size={18} aria-hidden="true" /></button></div>
      {children}
    </div>
  </div>;
}
