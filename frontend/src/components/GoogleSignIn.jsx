import React, { useEffect, useRef, useState } from 'react';
import { signInWithGoogle } from '../services/api.js';

let googleScript;
function loadGoogle() {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!googleScript) googleScript = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = resolve;
    script.onerror = () => { googleScript = null; reject(new Error('Google sign-in could not load. Please try again.')); };
    document.head.appendChild(script);
  });
  return googleScript;
}

export default function GoogleSignIn({ clientId, onAuthenticated, onError, remember }) {
  const container = useRef(null);
  const current = useRef({ onAuthenticated, onError, remember });
  current.current = { onAuthenticated, onError, remember };
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!clientId) return undefined;
    let active = true;
    loadGoogle().then(() => {
      if (!active) return;
      window.google.accounts.id.initialize({ client_id: clientId, callback: async response => {
        if (!active) return;
        setBusy(true);
        try {
          const session = await signInWithGoogle(response.credential);
          if (active) current.current.onAuthenticated({ ...session, remember_me: current.current.remember });
        } catch (error) { if (active) current.current.onError(error.message); }
        finally { if (active) setBusy(false); }
      } });
      window.google.accounts.id.renderButton(container.current, { theme: 'outline', size: 'large', shape: 'rectangular', text: 'continue_with', width: Math.min(400, container.current.clientWidth) });
    }).catch(error => { if (active) current.current.onError(error.message); });
    return () => { active = false; };
  }, [clientId]);
  return <div className="signin-google-area">
    {clientId ? <div ref={container} className="signin-google-button" aria-busy={busy} /> : <><button type="button" className="signin-google-unavailable" disabled><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" /><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z" /><path fill="#FBBC05" d="M10.5 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.7l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.1z" /><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.500 42.600 14.600 48 24 48z" /></svg> Continue with Google</button><small>Google sign-in is not available yet.</small></>}
    {busy && <small role="status">Signing in with Google…</small>}
  </div>;
}
