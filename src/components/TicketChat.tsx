'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sendChatAction } from '@/app/actions';

export type ChatMsg = {
  id: number; user_id: number | null; text: string; at: string; user_name: string | null; user_role?: string | null;
  reply_to?: number | null; reply_text?: string | null; reply_name?: string | null;
};

const POLL_MS = 15000;
const AV = ['#4f46e5', '#0ea5e9', '#16a34a', '#d97706', '#db2777', '#7c3aed', '#0d9488', '#dc2626'];

function color(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AV[h % AV.length];
}
function initials(name: string) {
  return name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
}
function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
}
function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
}
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

/*
 * Chat di halaman ticket. Pesan baru diambil berkala dari /api/tickets/[id]/chat
 * (hanya saat tab sedang dibuka), dan dikirim lewat server action tanpa reload.
 * Enter = kirim, Shift+Enter = baris baru. Tombol Balas di tiap pesan untuk reply; Esc membatalkan.
 */
export default function TicketChat({ ticketId, meId, canSend, lockedNote, initial }: { ticketId: number; meId: number; canSend: boolean; lockedNote?: string; initial: ChatMsg[] }) {
  const [msgs, setMsgs] = useState<ChatMsg[]>(initial);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMsg | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastId = useRef(initial.length ? initial[initial.length - 1].id : 0);

  const merge = useCallback((incoming: ChatMsg[]) => {
    if (!incoming.length) return;
    setMsgs((cur) => {
      const seen = new Set(cur.filter((m) => m.id > 0).map((m) => m.id));
      const add = incoming.filter((m) => !seen.has(m.id));
      if (!add.length) return cur;
      // Pesan sementara (id negatif) milik sendiri diganti dengan versi dari server.
      const mine = new Set(add.filter((m) => m.user_id === meId).map((m) => m.text));
      const kept = cur.filter((m) => !(m.id < 0 && mine.has(m.text)));
      return [...kept, ...add];
    });
    lastId.current = Math.max(lastId.current, ...incoming.map((m) => m.id));
  }, [meId]);

  const poll = useCallback(async () => {
    try {
      const r = await fetch(`/api/tickets/${ticketId}/chat?after=${lastId.current}`, { cache: 'no-store' });
      if (!r.ok) return;
      const j = (await r.json()) as { messages?: ChatMsg[] };
      merge(j.messages || []);
    } catch {}
  }, [ticketId, merge]);

  useEffect(() => {
    let h: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!h) h = setInterval(poll, POLL_MS); };
    const stop = () => { if (h) { clearInterval(h); h = null; } };
    const onVis = () => (document.hidden ? stop() : (poll(), start()));
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVis);
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [poll]);

  // Tetap di bawah saat pesan baru masuk, kecuali pengguna sedang membaca pesan lama.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);
  const onScroll = () => {
    const el = listRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    const rt = replyTo;
    const temp: ChatMsg = {
      id: -Date.now(), user_id: meId, text: body, at: new Date().toISOString(), user_name: 'Kamu',
      reply_to: rt?.id ?? null, reply_text: rt?.text ?? null, reply_name: rt?.user_name ?? null,
    };
    stick.current = true;
    setMsgs((cur) => [...cur, temp]);
    setText('');
    setReplyTo(null);
    const r = await sendChatAction(ticketId, body, rt?.id ?? null).catch(() => ({ error: 'Gagal mengirim. Cek koneksi lalu coba lagi.' }) as { error?: string });
    if (r.error) {
      setMsgs((cur) => cur.filter((m) => m.id !== temp.id));
      setText(body);
      setReplyTo(rt);
      setError(r.error);
    } else {
      await poll();
    }
    setSending(false);
  }

  function startReply(m: ChatMsg) {
    setReplyTo(m);
    inputRef.current?.focus();
  }
  function jumpTo(id: number) {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-mid="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  let prevDay = '';
  return (
    <section className="panel chat">
      <div className="panel-h">
        <h3>Chat</h3>
        <span className="small muted">{msgs.filter((m) => m.id > 0).length} pesan</span>
      </div>
      <div className="chat-list" ref={listRef} onScroll={onScroll} aria-live="polite">
        {!msgs.length ? <div className="empty">Belum ada pesan. Mulai obrolan soal ticket ini di sini.</div> : null}
        {msgs.map((m, i) => {
          const mine = m.user_id === meId;
          const day = dayKey(m.at);
          const showDay = day !== prevDay;
          prevDay = day;
          const prev = msgs[i - 1];
          const grouped = !showDay && prev && prev.user_id === m.user_id && new Date(m.at).getTime() - new Date(prev.at).getTime() < 5 * 60000;
          const name = m.user_name || 'Sistem';
          return (
            <div key={m.id}>
              {showDay ? <div className="chat-day">{fmtDay(m.at)}</div> : null}
              <div className={`chat-row${mine ? ' mine' : ''}${grouped ? ' grouped' : ''}`}>
                {!mine ? (
                  grouped ? <span className="chat-av-space" /> : <span className="avatar" style={{ background: color(name) }} title={name}>{initials(name)}</span>
                ) : null}
                <div className={`chat-b${m.id < 0 ? ' sending' : ''}`} data-mid={m.id}>
                  {!mine && !grouped ? <b className="chat-n">{name}</b> : null}
                  {m.reply_to ? (
                    <button type="button" className="chat-q" onClick={() => jumpTo(m.reply_to!)} title="Lihat pesan yang dibalas">
                      <b>{m.reply_name || 'Pesan'}</b>
                      <span>{m.reply_text ?? 'Pesan tidak tersedia'}</span>
                    </button>
                  ) : null}
                  <div className="chat-t">{m.text}</div>
                  <small className="chat-time">{m.id < 0 ? 'mengirim…' : fmtTime(m.at)}</small>
                </div>
                {canSend && m.id > 0 ? (
                  <button type="button" className="chat-reply" onClick={() => startReply(m)} aria-label={`Balas pesan ${name}`} title="Balas">↩</button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {error ? <div className="alert crit">{error}</div> : null}
      {canSend && replyTo ? (
        <div className="chat-replybar">
          <div className="chat-q static">
            <b>Membalas {replyTo.user_id === meId ? 'pesanmu' : replyTo.user_name || 'pesan'}</b>
            <span>{replyTo.text}</span>
          </div>
          <button type="button" className="btn sm" onClick={() => setReplyTo(null)} aria-label="Batal membalas">✕</button>
        </div>
      ) : null}
      {canSend ? (
        <form className="chat-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <textarea
            ref={inputRef}
            className="field"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
              if (e.key === 'Escape' && replyTo) { e.preventDefault(); setReplyTo(null); }
            }}
            placeholder="Tulis pesan…"
            title="Enter untuk kirim, Shift+Enter untuk baris baru"
            aria-label="Pesan chat"
            rows={1}
            maxLength={4000}
          />
          <button className="btn pri" disabled={sending || !text.trim()}>Kirim</button>
        </form>
      ) : (
        <p className="small muted">{lockedNote || 'Kamu hanya bisa membaca chat ini.'}</p>
      )}
    </section>
  );
}
