import BrandMark from '../components/BrandMark.jsx';
import RegistrationForm from '../components/RegistrationForm.jsx';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, ChefHat, Eye, EyeOff, Loader2, ShoppingBag } from 'lucide-react';
import { fetchAuthCapabilities, loginUser } from '../services/api.js';
import GoogleSignIn from '../components/GoogleSignIn.jsx';
import { ForgotPassword } from './ResetPasswordPage.jsx';
import './AuthPage.css';

const VARIANTS = {
  user: {
    headline: <>Good food deserves<br />a second chance.</>,
    blurb: 'Bid on fresh surplus meals from local restaurants before the timer runs out.',
    role: 'user',
  },
  admin: {
    headline: <>Prevent waste<br />before it happens.</>,
    blurb: 'Forecast demand, track stock risk and turn unavoidable surplus into recovered value.',
    role: 'admin',
  },
};

export default function AuthPage({ variant = 'user', initialMode = 'login', onAuthenticated, onNavigate, notice = '' }) {
  const copy = VARIANTS[variant];
  const isAdmin = variant === 'admin';
  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [remember, setRemember] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [capabilities, setCapabilities] = useState({});

  useEffect(() => {
    let active = true;
    fetchAuthCapabilities().then(data => { if (active) setCapabilities(data); }).catch(() => {});
    return () => { active = false; };
  }, []);

  const isRegister = !isAdmin && mode === 'register';

  const switchMode = (next) => {
    setMode(next);
    setError('');
    setFieldErrors({});
    setForgot(false);
  };

  const submit = async (event) => {
    event.preventDefault();
    if (loading) return;
    setError('');
    const errors = {};
    const identity = email.trim();
    const validEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(identity);
    const validMobile = /^(?:\+94|94|0)?7\d{8}$/.test(identity.replace(/[\s()-]/g, ''));
    if (!identity || !(validEmail || (!isAdmin && validMobile))) errors.username = isAdmin ? 'Enter a valid email address.' : 'Enter a valid email or Sri Lankan mobile number.';
    if (!password) errors.password = 'Password is required.';
    setFieldErrors(errors);
    if (Object.keys(errors).length) { document.getElementById(`signin-${Object.keys(errors)[0]}`)?.focus(); return; }
    setLoading(true);
    try {
      const session = await loginUser(email.trim(), password);
      if (session.user.role !== copy.role) {
        setError(isAdmin
          ? 'This account is not an admin account. Use the customer login instead.'
          : 'This is an admin account. Please use the admin login.');
        return;
      }
      onAuthenticated({ ...session, remember_me: remember });
    } catch (reason) {
      setError(reason.message);
    } finally {
      setLoading(false);
    }
  };

  if (isRegister) return <div className="registration-page">
    <header className="registration-header"><button type="button" className="auth-brand-link" onClick={() => onNavigate('home')}><BrandMark /><span><strong>SmartPlate</strong><small>Restaurant intelligence</small></span></button><button type="button" className="registration-back" onClick={() => onNavigate('home')}><ArrowLeft size={16} /> Back to home</button></header>
    <RegistrationForm onAuthenticated={onAuthenticated} onSignIn={() => switchMode('login')} />
  </div>;

  return <div className="lp-page">
    <section className="lp-visual">
      <button type="button" className="lp-brand" onClick={() => onNavigate('home')} aria-label="SmartPlate home">
        <BrandMark />
        <span>SmartPlate</span>
      </button>
      <div className="lp-visual-copy">
        <h2>{copy.headline}</h2>
        <p>{copy.blurb}</p>
      </div>
    </section>

    <main className="lp-side">
      {forgot ? <div className="lp-form lp-forgot"><ForgotPassword available={Boolean(capabilities.password_reset_enabled)} onBack={() => setForgot(false)} /></div> : <form className="lp-form" onSubmit={submit} noValidate>
        <h1>Sign in</h1>

        <div className="lp-switch" role="group" aria-label="Account type">
          <button type="button" aria-pressed={!isAdmin} onClick={() => onNavigate('user-login')}><ShoppingBag size={18} aria-hidden="true" /> Customer</button>
          <button type="button" aria-pressed={isAdmin} onClick={() => onNavigate('admin-login')}><ChefHat size={18} aria-hidden="true" /> Restaurant</button>
        </div>

        {notice && !error && <div className="lp-message lp-message-info" role="status">{notice}</div>}
        {error && <div className="lp-message lp-message-error" role="alert">{error}</div>}

        <div className="lp-field">
          <label htmlFor="signin-username">{isAdmin ? 'Email' : 'Email or mobile number'}</label>
          <input id="signin-username" className="lp-input" type={isAdmin ? 'email' : 'text'} autoComplete="username" placeholder={isAdmin ? 'admin@restaurant.com' : 'name@example.com or 771234567'} value={email} onChange={event => { setEmail(event.target.value); setFieldErrors(previous => ({ ...previous, username: '' })); }} required aria-invalid={Boolean(fieldErrors.username)} aria-describedby={fieldErrors.username ? 'signin-username-error' : undefined} />
          {fieldErrors.username && <small id="signin-username-error" className="lp-error">{fieldErrors.username}</small>}
        </div>

        <div className="lp-field">
          <div className="lp-label-row">
            <label htmlFor="signin-password">Password</label>
            <button type="button" className="lp-link" onClick={() => setForgot(true)}>Forgot password?</button>
          </div>
          <div className="lp-input-wrap">
            <input id="signin-password" className="lp-input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="Enter your password" value={password} onChange={event => { setPassword(event.target.value); setFieldErrors(previous => ({ ...previous, password: '' })); }} required aria-invalid={Boolean(fieldErrors.password)} aria-describedby={fieldErrors.password ? 'signin-password-error' : undefined} />
            <button type="button" className="lp-eye" onClick={() => setShowPassword(shown => !shown)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>{showPassword ? <EyeOff size={20} /> : <Eye size={20} />}</button>
          </div>
          {fieldErrors.password && <small id="signin-password-error" className="lp-error">{fieldErrors.password}</small>}
        </div>

        <label className="lp-remember"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} /><span>Remember me</span></label>

        <button type="submit" className="lp-submit" disabled={loading}>{loading ? <><Loader2 size={18} className="lp-spin" aria-hidden="true" /> Signing in…</> : 'Sign in'}</button>

        {!isAdmin && <>
          <div className="lp-divider" role="separator"><span>or</span></div>
          <GoogleSignIn clientId={capabilities.google_client_id} onAuthenticated={onAuthenticated} onError={setError} remember={remember} />
          <p className="lp-new">New here? <button type="button" className="lp-link" onClick={() => switchMode('register')}>Create an account</button> or <button type="button" className="lp-link" onClick={() => onNavigate('guest')}>browse as a guest</button></p>
        </>}
      </form>}
    </main>
  </div>;
}
