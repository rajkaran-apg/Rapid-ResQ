
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  MapPin, Camera, Video, Search, LogIn, Sun, Moon, Download,
  ArrowLeft, ArrowRight, ShieldCheck, CheckCircle2,
  AlertTriangle, ClipboardList, ChevronRight, Siren, WifiOff
} from 'lucide-react';

import { api } from '../lib/api.js';
import { TYPES, TYPE_ICON } from '../lib/constants.js';
import { getPosition, getLastKnownPosition, locationErrorMessage, reverseGeocode } from '../lib/geo.js';
import { MapPicker } from '../components/MapView.jsx';
import { ErrorBox, toast } from '../components/ui.jsx';
import { useAuth } from '../lib/auth.jsx';
import { useTheme } from '../lib/theme.jsx';
import { compressImage, enqueueRequest, queueCount } from '../lib/offlineQueue.js';

export default function Report() {
  const nav = useNavigate();
  const { user } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [step, setStep] = useState(1);
  const [f, setF] = useState({
    type: 'Accident',
    description: '',
    address: '',
    lat: null,
    lng: null,
    reporterName: '',
    reporterPhone: '',
    reporterEmail: '',
    image: '',
    video: ''
  });

  const [busy, setBusy] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);
  const [trackId, setTrackId] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [sosBusy, setSosBusy] = useState(false);
  const [sosDetails, setSosDetails] = useState({ description: '', address: '', reporterName: '', reporterPhone: '' });
  const [sosDetailsOpen, setSosDetailsOpen] = useState(false);

  useEffect(() => {
    const refresh = () => queueCount().then(setPendingCount).catch(() => {});
    const failed = event => toast(`A saved action could not be sent: ${event.detail.message}`, 'error');
    window.addEventListener('rapidresq:queue', refresh);
    window.addEventListener('rapidresq:queue-failed', failed);
    refresh();
    return () => { window.removeEventListener('rapidresq:queue', refresh); window.removeEventListener('rapidresq:queue-failed', failed); };
  }, []);

  const saveOfflineReport = async body => {
    const compressedImage = await compressImage(body.image);
    const offlineBody = { ...body };
    if (compressedImage) offlineBody.image = compressedImage;
    else delete offlineBody.image;
    const queued = await enqueueRequest({ kind: 'report', body: offlineBody });
    setDone({ queued: true, localId: queued.id, isSos: !!body.isSos });
    setPendingCount(count => count + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const sendSos = async () => {
    if (sosBusy) return;
    setSosBusy(true); setErr('');
    try {
      let point;
      try { point = await getPosition(); } catch { point = getLastKnownPosition(); }
      if (!point) throw new Error('Location is unavailable. Enable GPS once, then try SOS again.');
      const body = { type: 'Other', isSos: true, description: 'SOS — details pending', address: `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`, lat: point.lat, lng: point.lng, reporterName: 'Anonymous SOS', clientRequestId: crypto.randomUUID() };
      try {
        const result = await api('/incidents', { method: 'POST', body });
        const mine = JSON.parse(localStorage.getItem('rq_mine') || '[]');
        localStorage.setItem('rq_mine', JSON.stringify([result.id, ...mine].slice(0, 10)));
        setDone({ id: result.id, isSos: true, editToken: result.editToken });
      } catch (error) {
        if (error.status !== 0) throw error;
        await saveOfflineReport(body);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) { toast(error.message || locationErrorMessage(error), 'error'); }
    finally { setSosBusy(false); }
  };

  const scrollToTracking = () => document.getElementById('track-report')?.scrollIntoView({
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'start'
  });

  const set = k => e => {
    setF(x => ({ ...x, [k]: e.target.value }));
  };

  const place = async (lat, lng) => {
    setF(x => ({ ...x, lat, lng }));

    try {
      const address = await reverseGeocode(lat, lng);
      if (address) {
        setF(x => ({ ...x, address }));
      }
    } catch {
      toast('Could not find address. Enter it manually.', 'error');
    }
  };

  const useGps = async () => {
    setGpsBusy(true);

    try {
      const p = await getPosition();
      await place(p.lat, p.lng);
      toast('Location captured successfully', 'success');
    } catch (error) {
      toast(locationErrorMessage(error), 'error');
    } finally {
      setGpsBusy(false);
    }
  };

  const photo = e => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 1.5e6) {
      toast('Photo must be under 1.5 MB', 'error');
      e.target.value = '';
      return;
    }

    if (!file.type.startsWith('image/')) {
      toast('Please select an image file', 'error');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setF(x => ({ ...x, image: reader.result }));
    };
    reader.readAsDataURL(file);
  };

  const videoClip = e => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) {
      toast('Video must be under 6 MB. Choose a short clip.', 'error');
      e.target.value = '';
      return;
    }
    if (!['video/mp4', 'video/webm', 'video/quicktime'].includes(file.type)) {
      toast('Please choose an MP4, WebM, or MOV video.', 'error');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setF(x => ({ ...x, video: reader.result }));
    reader.readAsDataURL(file);
  };

  const nextStep = () => {
    setErr('');

    if (step === 2 && !f.address.trim()) {
      setErr('Please enter the incident address or landmark.');
      return;
    }

    if (step === 3 && !f.description.trim()) {
      setErr('Please describe what happened.');
      return;
    }

    setStep(current => Math.min(5, current + 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const previousStep = () => {
    setErr('');
    setStep(current => Math.max(1, current - 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const submit = async e => {
    e.preventDefault();
    setErr('');
    setBusy(true);

    try {
      const body = { ...f, clientRequestId: crypto.randomUUID() };

      if (!body.reporterEmail) delete body.reporterEmail;
      if (!body.image) delete body.image;
      if (!body.video) delete body.video;

      if (body.lat == null) {
        delete body.lat;
        delete body.lng;
      }

      let r;
      try { r = await api('/incidents', { method: 'POST', body }); }
      catch (error) {
        if (error.status !== 0) throw error;
        await saveOfflineReport(body);
        return;
      }

      const mine = JSON.parse(
        localStorage.getItem('rq_mine') || '[]'
      );

      localStorage.setItem(
        'rq_mine',
        JSON.stringify([r.id, ...mine].slice(0, 10))
      );

      setDone(r.id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  const recentReports = JSON.parse(
    localStorage.getItem('rq_mine') || '[]'
  ).slice(0, 3);

  const surfaceStyle = {
    background: 'var(--surface)',
    borderColor: 'var(--border-color)',
    color: 'var(--text-primary)'
  };

  const secondaryStyle = {
    color: 'var(--text-secondary)'
  };

  if (done) {
    const reportId = typeof done === 'string' ? done : done.id;
    return (
      <div className="min-h-screen px-4 py-10" style={{ background: 'var(--app-bg)' }}>
        <div className="card mx-auto mt-8 max-w-md p-6 text-center">
          <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-emerald-500/10">
            {done.queued ? <WifiOff size={40} className="text-amber-400" /> : <CheckCircle2 size={46} className="text-emerald-500" />}
          </div>

          <h2 className="mt-5 text-2xl font-extrabold">
            {done.queued ? 'Saved on this phone' : done.isSos ? 'SOS sent to control room' : 'Report submitted!'}
          </h2>

          <p className="mt-2 text-sm" style={secondaryStyle}>
            {done.queued ? 'This report is stored securely on this phone and will be sent automatically when internet returns.' : done.isSos ? 'Your location has been shared with the control room. Add more details whenever it is safe.' : 'Your emergency report has been received. Our control room will verify the details and coordinate a response.'}
          </p>

          <div className="my-5 rounded-2xl p-4" style={{ background: 'var(--surface-soft)' }}>
            <p className="text-xs font-semibold uppercase tracking-wider" style={secondaryStyle}>
              {done.queued ? 'Local reference (not a tracking ID)' : 'Your tracking ID'}
            </p>
            <div className="mt-2 break-all font-mono text-2xl font-bold tracking-wider">
              {done.queued ? done.localId.slice(0, 8).toUpperCase() : reportId}
            </div>
          </div>

          <button
            className="btn w-full"
            disabled={done.queued}
            onClick={() => nav('/track/' + reportId)}
          >
            {done.queued ? 'Tracking starts after it is sent' : 'Track live status'} <ArrowRight size={18} />
          </button>

          {done.isSos && done.editToken && <div className="mt-4 rounded-2xl border border-red-500/25 p-4 text-left">
            <button className="text-sm font-bold text-red-400" onClick={() => setSosDetailsOpen(open => !open)}>{sosDetailsOpen ? 'Hide' : 'Add more details'} about this SOS</button>
            {sosDetailsOpen && <form className="mt-3 space-y-3" onSubmit={async e => { e.preventDefault(); try { await api(`/track/${reportId}/details`, { method: 'PATCH', body: { token: done.editToken, ...sosDetails } }); toast('SOS details shared with control room', 'success'); setSosDetailsOpen(false); } catch (error) { toast(error.message, 'error'); } }}>
              <textarea className="inp" required minLength={10} placeholder="What happened?" value={sosDetails.description} onChange={e => setSosDetails(x => ({ ...x, description: e.target.value }))} />
              <input className="inp" required placeholder="Address or landmark" value={sosDetails.address} onChange={e => setSosDetails(x => ({ ...x, address: e.target.value }))} />
              <input className="inp" placeholder="Your name (optional)" value={sosDetails.reporterName} onChange={e => setSosDetails(x => ({ ...x, reporterName: e.target.value }))} />
              <input className="inp" type="tel" placeholder="Phone number (optional)" value={sosDetails.reporterPhone} onChange={e => setSosDetails(x => ({ ...x, reporterPhone: e.target.value }))} />
              <button className="btn w-full">Send details</button>
            </form>}
          </div>}

          <button
            className="btn-ghost btn mt-3 w-full"
            onClick={() => {
              setDone(null);
              setSosDetailsOpen(false);
              setStep(1);
              setF({
                type: 'Accident',
                description: '',
                address: '',
                lat: null,
                lng: null,
                reporterName: '',
                reporterPhone: '',
                reporterEmail: '',
                image: '',
                video: ''
              });
            }}
          >
            Report another incident
          </button>

          <Link to="/" className="mt-5 inline-block text-sm" style={{ color: 'var(--accent)' }}>
            Back to home
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div
      className="rr-report-page min-h-screen px-4 pb-12"
      style={{ background: 'var(--app-bg)', color: 'var(--text-primary)' }}
    >
      <div className="mx-auto max-w-5xl">

        {/* Header */}
        <header className="flex items-center justify-between py-5">
          <Link to="/" className="flex items-center gap-2">
            <img
              src="/rapidresq-logo.png"
              alt="RapidResQ"
              className="h-11 w-11 object-contain"
            />
            <div>
              <div className="text-xl font-extrabold tracking-tight">
                Rapid<span style={{ color: 'var(--accent)' }}>ResQ</span>
              </div>
              <div className="text-[10px] font-semibold tracking-widest" style={secondaryStyle}>
                EVERY SECOND MATTERS
              </div>
            </div>
          </Link>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              className="grid h-10 w-10 place-items-center rounded-xl border"
              style={surfaceStyle}
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
            </button>

            <Link
              to={user ? '/app' : '/login'}
              className="btn btn-sm"
            >
              <LogIn size={16} />
              {user ? 'Open app' : 'Staff login'}
            </Link>
          </div>
        </header>

        {/* Intro */}
        <section className="rr-report-hero mb-4">
          <div className="rr-report-hero-copy">
            <div className="mb-2 inline-flex items-center gap-2 text-xs font-semibold"
              style={{ background: 'var(--surface-soft)', color: 'var(--accent)' }}>
              <ShieldCheck size={15} />
              PUBLIC EMERGENCY REPORT
            </div>

            <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
              How can we <span style={{ color: 'var(--accent)' }}>help?</span>
            </h1>

            <p className="mt-2 text-sm" style={secondaryStyle}>
              Send an emergency report to the RapidResQ response team.
            </p>

            <div className="rr-report-hero-actions">
              <button type="button" onClick={scrollToTracking} className="rr-track-shortcut">
                Already reported? Track your update <ChevronRight size={16} />
              </button>
              <a
                href="/downloads/RapidResQ.apk"
                className="rr-app-download"
                download="RapidResQ.apk"
                aria-label="Download the RapidResQ Android app"
              >
                <Download size={15} />
                <span>Download Android app</span>
              </a>
            </div>
          </div>
          <div className="rr-response-stack">
            <div className="rr-response-scene" aria-hidden="true">
              <div className="rr-scene-road road-a" /><div className="rr-scene-road road-b" /><div className="rr-scene-road road-c" />
              <svg className="rr-scene-route" viewBox="0 0 320 190" fill="none">
                <path className="rr-route-shadow" d="M36 145C74 145 72 83 132 83S184 127 226 127S256 58 282 57" />
                <path className="rr-route-line" d="M36 145C74 145 72 83 132 83S184 127 226 127S256 58 282 57" />
              </svg>
              <span className="rr-scene-pin pin-report"><i /><small>REPORT</small></span>
              <span className="rr-scene-pin pin-unit"><i /><small>UNIT 04</small></span>
              <span className="rr-scene-label">FIELD RESPONSE · LIVE</span>
            </div>
            <div className="rr-scene-dispatch"><span className="rr-dispatch-signal"><i /><i /><i /></span><b>Response network</b><small>Coordinating nearby help</small><span className="rr-dispatch-state"><i /> READY</span></div>
          </div>
        </section>

        <section className="rr-sos-panel mb-6" aria-label="Emergency SOS">
          <div className="rr-sos-copy">
            <span className="rr-sos-kicker"><AlertTriangle size={15} /> Need help right now?</span>
            <p>Share your location with the control room in one tap.</p>
          </div>
          <button type="button" onClick={sendSos} disabled={sosBusy} className="rr-sos-button" aria-label="Send an emergency SOS with your location">
            <Siren size={20} className={sosBusy ? 'animate-pulse' : ''} />{sosBusy ? 'Getting location…' : 'Send SOS'}
          </button>
          <a className="rr-call-112" href="tel:112">For immediate life-threatening danger, call <strong>112</strong></a>
        </section>

        {pendingCount > 0 && <div className="mb-5 flex items-center gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 p-3 text-sm text-amber-300"><WifiOff size={17} /> {pendingCount} saved {pendingCount === 1 ? 'action' : 'actions'} waiting for internet.</div>}

        {/* Progress */}
        <div className="rr-progress-card mb-3" aria-label={`Step ${step} of 5`}>
          <div className="mb-3 flex items-center justify-between">
            <div>
              <div className="text-sm font-bold">
                Step {step} of 5
              </div>
              <div className="mt-1 text-xs" style={secondaryStyle}>
                {['Incident type', 'Location', 'What happened', 'Photo or video (optional)', 'Contact information'][step - 1]}
              </div>
            </div>

            <div className="text-sm font-bold" style={{ color: 'var(--accent)' }}>
              {Math.round(step * 20)}%
            </div>
          </div>

          <div className="h-2 overflow-hidden rounded-full" style={{ background: 'var(--surface-soft)' }}>
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${step * 20}%`,
                background: 'var(--accent)'
              }}
            />
          </div>

          <div className="rr-step-labels mt-4">
            {['Type', 'Location', 'Details', 'Photo', 'Contact'].map((label, index) => {
              const number = index + 1;
              const active = step === number;
              const complete = step > number;
              return <div key={label} className={`rr-step-label${active ? ' is-active' : ''}${complete ? ' is-complete' : ''}`} aria-current={active ? 'step' : undefined}>
                <span>{complete ? <CheckCircle2 size={15} /> : number}</span>{label}
              </div>;
            })}
          </div>
        </div>

        <form className="card rr-report-form p-5 sm:p-6" onSubmit={submit}>

          {step <= 4 && (
            <>
              <div className="mb-5">
                <h2 className="text-xl font-extrabold">{['Choose the incident type', 'Where is it happening?', 'What happened?', 'Add a photo or video'][step - 1]}</h2>
                <p className="mt-1 text-sm" style={secondaryStyle}>{['Choose the option that best fits.', 'Share the location so responders can find you.', 'A few details help us send the right response.', 'A photo or short video can help responders prepare. This step is optional.'][step - 1]}</p>
              </div>

              <div className={step === 1 ? '' : 'hidden'}>
              <label className="lbl">Select incident type</label>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {TYPES.map(t => (
                  <button
                    type="button"
                    key={t}
                    onClick={() => setF(x => ({ ...x, type: t }))}
                    aria-pressed={f.type === t}
                    className={`rr-incident-choice rounded-2xl border p-4 text-left transition active:scale-95 ${f.type === t ? 'is-selected' : ''}`}
                    style={{
                      background: f.type === t ? 'var(--accent)' : 'var(--surface-soft)',
                      borderColor: f.type === t ? 'var(--accent)' : 'var(--border-color)',
                      color: f.type === t ? '#fff' : 'var(--text-primary)'
                    }}
                  >
                    <div className="mb-2 text-2xl">{TYPE_ICON[t]}</div>
                    <div className="text-sm font-bold">{t}</div>
                    {f.type === t && (
                      <div className="mt-1 text-xs text-white/80">
                        Selected ✓
                      </div>
                    )}
                  </button>
                ))}
              </div>
              </div>

              <div className={step === 3 ? '' : 'hidden'}>
              <label className="lbl">Describe the situation</label>
              <textarea
                required
                rows={4}
                className="inp"
                value={f.description}
                onChange={set('description')}
                placeholder="Describe what happened, how many people are affected, and any immediate danger..."
              />
              </div>

              <div className={step === 2 ? '' : 'hidden'}>
              <label className="lbl">Incident location</label>

              <button
                type="button"
                className="btn w-full"
                onClick={useGps}
                disabled={gpsBusy}
              >
                <MapPin size={18} />
                {gpsBusy ? 'Getting your location...' : 'Use my current location'}
              </button>

              <div className="mt-3 overflow-hidden rounded-2xl border"
                style={{ borderColor: 'var(--border-color)' }}>
                <MapPicker lat={f.lat} lng={f.lng} onPick={place} />
              </div>

              <p className="mt-2 text-xs" style={secondaryStyle}>
                Or tap the map to drop a location pin.
              </p>

              <input
                required
                className="inp mt-3"
                placeholder="Address / street / nearby landmark"
                value={f.address}
                onChange={set('address')}
              />
              </div>

              <div className={step === 4 ? '' : 'hidden'}>
              <label className="lbl">Incident photo (optional)</label>

              <label
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-sm font-semibold transition hover:opacity-80"
                style={{
                  background: 'var(--surface-soft)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)'
                }}
              >
                <Camera size={20} />
                {f.image ? 'Photo added — choose another' : 'Take or upload a photo'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={photo}
                />
              </label>

              {f.image && (
                <div className="mt-3">
                  <img
                    src={f.image}
                    alt="Incident preview"
                    className="max-h-48 rounded-xl object-cover"
                  />
                </div>
              )}

              <label className="lbl mt-5">Short incident video (optional)</label>
              <label className="rr-media-upload">
                <Video size={19} />
                {f.video ? 'Video added — choose another' : 'Record or choose a video'}
                <input type="file" accept="video/mp4,video/webm,video/quicktime" capture="environment" className="hidden" onChange={videoClip} />
              </label>
              <p className="mt-2 text-xs" style={secondaryStyle}>Keep clips under 6 MB for a faster upload.</p>
              {f.video && <video className="rr-report-video-preview mt-3" controls playsInline preload="metadata" src={f.video}>Video preview is not supported on this device.</video>}
              </div>

              <div className="mt-5">
                <ErrorBox message={err} />
              </div>

              <div className="rr-report-submit-bar mt-4 grid grid-cols-2 gap-3">
                <button type="button" className="btn-ghost btn" onClick={previousStep} disabled={step === 1}>
                  <ArrowLeft size={17} /> Back
                </button>
                <button type="button" onClick={nextStep} className="btn py-3 text-base">
                  {step === 4 ? 'Continue to contact' : 'Continue'} <ArrowRight size={18} />
                </button>
              </div>
            </>
          )}

          {step === 5 && (
            <>
              <div className="mb-5">
                <h2 className="text-xl font-extrabold">
                  Who is reporting?
                </h2>
                <p className="mt-1 text-sm" style={secondaryStyle}>
                  We need your contact details for coordination and updates.
                </p>
              </div>

              <div className="mb-5 rounded-2xl p-4" style={{ background: 'var(--surface-soft)' }}>
                <div className="mb-3 flex items-center gap-2 text-sm font-bold">
                  <ClipboardList size={18} style={{ color: 'var(--accent)' }} />
                  Incident summary
                </div>

                <div className="flex justify-between gap-3 text-sm">
                  <span style={secondaryStyle}>Incident type</span>
                  <strong>{TYPE_ICON[f.type]} {f.type}</strong>
                </div>

                <div className="mt-2 text-sm">
                  <span style={secondaryStyle}>Description</span>
                  <p className="mt-1">{f.description}</p>
                </div>

                <div className="mt-3 text-sm">
                  <span style={secondaryStyle}>Location</span>
                  <p className="mt-1">{f.address}</p>
                </div>

                <button
                  type="button"
                  onClick={() => { setErr(''); setStep(1); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                  className="mt-3 text-sm font-semibold"
                  style={{ color: 'var(--accent)' }}
                >
                  Edit incident details
                </button>
              </div>

              <label className="lbl">Your full name</label>
              <input
                required
                className="inp"
                value={f.reporterName}
                onChange={set('reporterName')}
                placeholder="Enter your name"
              />

              <label className="lbl">Mobile number</label>
              <input
                required
                type="tel"
                inputMode="tel"
                className="inp"
                value={f.reporterPhone}
                onChange={set('reporterPhone')}
                placeholder="98765 43210"
              />

              <label className="lbl">Email address (optional)</label>
              <input
                type="email"
                className="inp"
                value={f.reporterEmail}
                onChange={set('reporterEmail')}
                placeholder="you@example.com"
              />

              <div className="mt-5">
                <ErrorBox message={err} />
              </div>

              <div className="rr-report-submit-bar mt-4 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  className="btn-ghost btn"
                  onClick={previousStep}
                  disabled={busy}
                >
                  <ArrowLeft size={17} /> Back
                </button>

                <button
                  type="submit"
                  className="btn"
                  disabled={busy}
                >
                  {busy ? 'Submitting...' : 'Submit report'}
                  {!busy && <ArrowRight size={17} />}
                </button>
              </div>

              <p className="mt-4 text-center text-xs" style={secondaryStyle}>
                Your information will be shared with the response team for this incident.
              </p>
            </>
          )}
        </form>

        {/* Tracking */}
        <div id="track-report" className="card rr-track-card mt-5 p-5">
          <div className="flex items-center gap-2">
            <Search size={20} style={{ color: 'var(--accent)' }} />
            <h3 className="font-bold">Track an incident</h3>
          </div>

          <p className="mt-1 text-sm" style={secondaryStyle}>
            Already have a tracking ID? Enter it below.
          </p>

          <form
            className="mt-3 flex gap-2"
            onSubmit={e => {
              e.preventDefault();
              if (trackId.trim()) {
                nav('/track/' + trackId.trim().toUpperCase());
              }
            }}
          >
            <input
              className="inp min-w-0"
              placeholder="RR-XXXXXXXX"
              value={trackId}
              onChange={e => setTrackId(e.target.value)}
            />

            <button className="btn" type="submit">
              <Search size={18} />
            </button>
          </form>

          {recentReports.length > 0 && (
            <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--border-color)' }}>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider" style={secondaryStyle}>
                Recent reports
              </p>

              {recentReports.map(id => (
                <Link
                  key={id}
                  to={'/track/' + id}
                  className="mb-2 block rounded-lg p-2 text-sm font-semibold"
                  style={{ background: 'var(--surface-soft)', color: 'var(--accent)' }}
                >
                  ↗ {id}
                </Link>
              ))}
            </div>
          )}
        </div>

        <footer className="py-7 text-center text-xs" style={secondaryStyle}>
          <ShieldCheck size={17} className="mx-auto mb-2" />
          RapidResQ · Report. Respond. Resolve.
        </footer>
      </div>
    </div>
  );
}
