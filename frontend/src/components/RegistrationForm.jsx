import React, { useState } from 'react';
import { Check, Circle, Eye, EyeOff, Loader2, Mail, Phone } from 'lucide-react';
import { registerUser } from '../services/api.js';
import BrandMark from './BrandMark.jsx';
import './RegistrationForm.css';

const initialValues = { title: 'Mr.', firstName: '', lastName: '', country: 'Sri Lanka', phone: '', email: '', password: '', confirm: '', emailUsername: true, mobileUsername: false };
const namePattern = /^[\p{L}\p{M}][\p{L}\p{M} '’.-]*$/u;

function validate(values) {
  const errors = {};
  if (!['Mr.', 'Mrs.', 'Ms.', 'Miss', 'Dr.', 'Mx.'].includes(values.title)) errors.title = 'Select your title.';
  for (const [key, label, max] of [['firstName', 'First name', 59], ['lastName', 'Last name', 60]]) {
    if (!values[key].trim()) errors[key] = `${label} is required.`;
    else if (!namePattern.test(values[key].trim())) errors[key] = 'Use letters, spaces, apostrophes, hyphens or initials.';
    else if (values[key].trim().length > max) errors[key] = `Use at most ${max} characters.`;
  }
  if (values.country !== 'Sri Lanka') errors.country = 'Select Sri Lanka.';
  if (!values.phone.trim()) errors.phone = 'Mobile number is required.';
  else if (!/^(?:\+94|94|0)?7\d{8}$/.test(values.phone.replace(/[\s()-]/g, ''))) errors.phone = 'Enter a valid Sri Lankan mobile number, e.g. 0771234567.';
  if (!values.email.trim()) errors.email = 'Email is required.';
  else if (values.email.trim().length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email.trim())) errors.email = 'Enter a valid email address.';
  if (values.password.length < 8 || values.password.length > 128) errors.password = 'Use between 8 and 128 characters.';
  else if (!/\p{L}/u.test(values.password) || !/\p{N}/u.test(values.password)) errors.password = 'Include at least one letter and one number.';
  if (!values.confirm) errors.confirm = 'Confirm your password.';
  else if (values.confirm !== values.password) errors.confirm = 'Passwords do not match.';
  if (!values.emailUsername && !values.mobileUsername) errors.usernameOptions = 'Please select one or more username options.';
  return errors;
}

/* What the member card shows. These only change the display, never the values that are sent. */
function cardPhone(raw) {
  let digits = raw.replace(/[\s()-]/g, '').replace(/^\+/, '');
  if (digits.startsWith('94')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  digits = digits.replace(/\D/g, '').slice(0, 9);
  if (!digits) return '';
  return `+94 ${[digits.slice(0, 2), digits.slice(2, 5), digits.slice(5, 9)].filter(Boolean).join(' ')}`;
}
const nameSize = (name) => (name.length <= 13 ? 'lg' : name.length <= 20 ? 'md' : 'sm');

function FormField({ name, label, error, className = '', children }) {
  return <div className={`rg-field ${className} ${error ? 'has-error' : ''}`.trim()}>
    <label htmlFor={`register-${name}`}>{label}</label>
    {children}
    {error && <small id={`register-${name}-error`} className="rg-error">{error}</small>}
  </div>;
}

function MemberCard({ values }) {
  const name = `${values.firstName.trim()} ${values.lastName.trim()}`.trim().replace(/\s+/g, ' ');
  const email = values.email.trim();
  const phone = cardPhone(values.phone);
  return <div className="rg-stage" aria-hidden="true">
    <div className="rg-card-wrap">
      <div className="rg-card-back" />
      <div className="rg-card">
        <div className="rg-card-brand"><BrandMark /><span>SmartPlate</span></div>
        <div className="rg-card-plate">
          <svg viewBox="0 0 300 300" focusable="false">
            <circle cx="150" cy="150" r="145" fill="none" stroke="#2b5b46" strokeWidth="10" />
            <circle cx="150" cy="150" r="145" fill="none" stroke="#f2b632" strokeWidth="10" strokeLinecap="round" pathLength="100" strokeDasharray="32 100" transform="rotate(32 150 150)" />
          </svg>
          <img src="/images/menu-seafood-fried-rice.jpg" alt="" />
        </div>
        <div className="rg-card-info">
          <div className={`rg-card-name rg-name-${nameSize(name)} ${name ? '' : 'is-empty'}`}>{name || 'Your name'}</div>
          <div className="rg-card-contact">
            <span className={`rg-card-line rg-card-email ${email ? '' : 'is-empty'}`}><Mail size="1.15em" /><span>{email || 'you@example.com'}</span></span>
            <span className={`rg-card-line ${phone ? '' : 'is-empty'}`}><Phone size="1.15em" /><span>{phone || '+94 7X XXX XXXX'}</span></span>
          </div>
        </div>
      </div>
    </div>
  </div>;
}

export default function RegistrationForm({ onAuthenticated, onSignIn, onHome }) {
  const [values, setValues] = useState(initialValues);
  const [touched, setTouched] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [serverError, setServerError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const errors = validate(values);
  const errorFor = name => submitted || touched[name] ? errors[name] : undefined;
  const update = (name, value) => { setValues(previous => ({ ...previous, [name]: value })); setServerError(''); };
  const fieldProps = (name, extraDescribedBy) => ({
    id: `register-${name}`, name, value: values[name], required: true,
    onChange: event => update(name, event.target.value),
    onBlur: () => setTouched(previous => ({ ...previous, [name]: true })),
    'aria-invalid': Boolean(errorFor(name)),
    'aria-describedby': [extraDescribedBy, errorFor(name) && `register-${name}-error`].filter(Boolean).join(' ') || undefined,
  });

  const submit = async event => {
    event.preventDefault();
    if (loading) return;
    setSubmitted(true);
    setServerError('');
    if (Object.keys(errors).length) {
      document.getElementById(`register-${Object.keys(errors)[0]}`)?.focus();
      return;
    }
    setLoading(true);
    try {
      const firstName = values.firstName.trim().replace(/\s+/g, ' ');
      const lastName = values.lastName.trim().replace(/\s+/g, ' ');
      const session = await registerUser(`${firstName} ${lastName}`, values.email.trim(), values.password, {
        title: values.title, first_name: firstName, last_name: lastName,
        country: values.country, country_code: '+94', phone_number: values.phone,
        use_email_username: values.emailUsername, use_mobile_username: values.mobileUsername,
      });
      onAuthenticated(session);
    } catch (error) {
      setServerError(error.message);
    } finally {
      setLoading(false);
    }
  };

  const password = values.password;
  const checks = [
    ['8 or more characters', password.length >= 8 && password.length <= 128],
    ['A letter', /\p{L}/u.test(password)],
    ['A number', /\p{N}/u.test(password)],
  ];
  const noUsername = !values.emailUsername && !values.mobileUsername;

  return <div className="rg-page">
    <main className="rg-panel">
      <form className="rg-form" onSubmit={submit} noValidate aria-labelledby="registration-title" aria-busy={loading}>
        <button type="button" className="rg-brand" onClick={onHome} aria-label="SmartPlate home"><BrandMark /><span>SmartPlate</span></button>
        <h1 id="registration-title">Get your member card</h1>
        <p className="rg-signin">Already a member? <button type="button" className="rg-link" onClick={onSignIn} disabled={loading}>Sign in</button></p>
        {serverError && <div className="rg-banner error" role="alert">{serverError}</div>}
        {submitted && Object.keys(errors).length > 0 && <div className="rg-banner error" role="alert">Please check the highlighted fields before registering.</div>}
        <fieldset className="rg-fields" disabled={loading}>
          <legend className="rg-sr-only">Your account details</legend>
          <div className="rg-row rg-row-name">
            <FormField name="title" label="Title" error={errorFor('title')} className="rg-title"><select {...fieldProps('title')}>{['Mr.', 'Mrs.', 'Ms.', 'Miss', 'Dr.', 'Mx.'].map(title => <option key={title}>{title}</option>)}</select></FormField>
            <FormField name="firstName" label="First name" error={errorFor('firstName')} className="rg-first"><input {...fieldProps('firstName')} type="text" autoComplete="given-name" maxLength={59} /></FormField>
            <FormField name="lastName" label="Last name" error={errorFor('lastName')} className="rg-last"><input {...fieldProps('lastName')} type="text" autoComplete="family-name" maxLength={60} /></FormField>
          </div>
          <div className="rg-row rg-row-contact">
            <FormField name="country" label="Country" error={errorFor('country')}><select {...fieldProps('country')} autoComplete="country-name"><option>Sri Lanka</option></select></FormField>
            <FormField name="phone" label="Mobile number" error={errorFor('phone')}>
              <div className="rg-phone"><span className="rg-prefix" aria-hidden="true">+94</span><input {...fieldProps('phone')} type="tel" inputMode="tel" autoComplete="tel-national" placeholder="77 123 4567" maxLength={30} /></div>
            </FormField>
          </div>
          <FormField name="email" label="Email" error={errorFor('email')}><input {...fieldProps('email')} type="email" autoComplete="email" placeholder="you@example.com" maxLength={254} /></FormField>
          <div className="rg-row rg-row-pass">
            <FormField name="password" label="Password" error={errorFor('password')}>
              <div className="rg-password"><input {...fieldProps('password', 'register-password-checks')} type={showPassword ? 'text' : 'password'} autoComplete="new-password" maxLength={128} /><button type="button" aria-label={showPassword ? 'Hide passwords' : 'Show passwords'} aria-pressed={showPassword} onClick={() => setShowPassword(show => !show)}>{showPassword ? <EyeOff size={20} /> : <Eye size={20} />}</button></div>
            </FormField>
            <FormField name="confirm" label="Confirm password" error={errorFor('confirm')}><input {...fieldProps('confirm')} type={showPassword ? 'text' : 'password'} autoComplete="new-password" maxLength={128} /></FormField>
          </div>
          <ul id="register-password-checks" className="rg-checks" aria-label="Password requirements">
            {checks.map(([text, met]) => <li key={text} className={met ? 'is-met' : ''}>{met ? <Check size={16} strokeWidth={2.5} aria-hidden="true" /> : <Circle size={14} aria-hidden="true" />}<span>{text}</span><span className="rg-sr-only">{met ? ' (done)' : ' (not yet)'}</span></li>)}
          </ul>
          <fieldset id="register-usernameOptions" className="rg-usernames" tabIndex={-1} aria-describedby={noUsername ? 'register-usernameOptions-error' : undefined} aria-invalid={Boolean(errorFor('usernameOptions'))}>
            <legend>Sign in using</legend>
            <div className="rg-boxes">
              <label className={values.emailUsername ? 'is-on' : ''}><input type="checkbox" checked={values.emailUsername} onChange={event => update('emailUsername', event.target.checked)} /><span>Email</span></label>
              <label className={values.mobileUsername ? 'is-on' : ''}><input type="checkbox" checked={values.mobileUsername} onChange={event => update('mobileUsername', event.target.checked)} /><span>Mobile number</span></label>
            </div>
          </fieldset>
          {noUsername && <div id="register-usernameOptions-error" className={`rg-banner ${submitted ? 'error' : 'warning'}`} role={submitted ? 'alert' : 'status'}>Please select one or more username options.</div>}
          <button type="submit" className="rg-submit" disabled={loading}>{loading ? <><Loader2 size={18} className="rg-spin" aria-hidden="true" /> Creating account…</> : 'Create account'}</button>
        </fieldset>
      </form>
    </main>

    <section className="rg-showcase">
      <div className="rg-showcase-copy">
        <h2>Your seat at<br />tonight's auctions.</h2>
        <p>Bid on fresh surplus meals before the timer runs out.</p>
      </div>
      <MemberCard values={values} />
      <p className="rg-caption">The card updates as you type.</p>
    </section>
  </div>;
}
