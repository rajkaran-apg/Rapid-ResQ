import { useState } from 'react';
import { MessageCircle, Send, X } from 'lucide-react';
import { api } from '../lib/api.js';

export default function Assistant() {
  const [open, setOpen] = useState(false), [message, setMessage] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [items, setItems] = useState([]);
  const send = async event => {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy) return;
    setMessage(''); setError(''); setBusy(true); setItems(list => [...list, { from: 'you', text }]);
    try {
      const result = await api('/ai/chat', { method: 'POST', body: { message: text } });
      setItems(list => [...list, { from: 'assistant', text: result.response }]);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return <>
    {open && <section aria-label="Operations assistant" className="rr-assistant-panel fixed bottom-24 right-3 z-[60] flex h-[min(70vh,32rem)] w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl md:bottom-20">
      <header className="flex items-center justify-between border-b border-white/10 px-4 py-3"><div><b>Operations assistant</b><div className="text-xs text-slate-400">Local role-scoped data · no external AI calls</div></div><button aria-label="Close assistant" className="btn-ghost btn-sm btn" onClick={() => setOpen(false)}><X size={18} /></button></header>
      <div className="flex-1 space-y-3 overflow-y-auto p-3" aria-live="polite">
        {items.length === 0 && <p className="text-sm text-slate-400">Ask for an active-incident or team-availability briefing.</p>}
        {items.map((item, index) => <div key={index} className={`max-w-[90%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${item.from === 'you' ? 'ml-auto bg-blue-600 text-white' : 'bg-white/10 text-slate-100'}`}>{item.text}</div>)}
        {busy && <div className="text-sm text-slate-400">Checking current operations…</div>}
        {error && <div role="alert" className="text-sm text-red-300">{error}</div>}
      </div>
      <form onSubmit={send} className="flex gap-2 border-t border-white/10 p-3"><label className="sr-only" htmlFor="assistant-message">Ask the operations assistant</label><input id="assistant-message" className="inp min-w-0" maxLength={500} value={message} onChange={event => setMessage(event.target.value)} placeholder="Ask a question…" /><button className="btn" aria-label="Send message" disabled={busy || !message.trim()}><Send size={18} /></button></form>
    </section>}
    <button aria-label={open ? 'Close assistant' : 'Open operations assistant'} onClick={() => setOpen(value => !value)} className="rr-assistant-launcher fixed bottom-20 right-4 z-[55] flex h-12 w-12 items-center justify-center rounded-full bg-blue-600 text-white shadow-lg hover:bg-blue-500 md:bottom-5"><MessageCircle size={22} /></button>
  </>;
}
