import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { all, Row } from '@/lib/db';
import { APP_NAME, BREAKDOWN_CATEGORIES, PRE_CATEGORIES, ROLES, STP_UNITS } from '@/lib/config';
import { fmtDateTime } from '@/lib/time';
import PrintButton from '@/components/PrintButton';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Data Admin (PDF)' };

const hrs = (h: number) => (Math.round(h * 10) / 10).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const jam = (m: number) => (m / 60).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (rows: Row[], k: string) => rows.reduce((s, r) => s + r[k], 0);

/** Versi baca-saja dari halaman Admin, ditata untuk dicetak / disimpan sebagai PDF (A4). */
export default async function AdminPdfPage() {
  const u = await requireUser();
  if (u.role !== 'admin') redirect('/board');
  const users = await all('SELECT * FROM users ORDER BY active DESC, id') as Row[];
  const types = await all('SELECT * FROM production_types ORDER BY sort') as Row[];
  const breakdown = await all('SELECT * FROM production_breakdown ORDER BY category, sort, id') as Row[];
  const of = (key: string) => breakdown.filter((r) => r.category === key);
  const pre = PRE_CATEGORIES.map((c) => ({ c, rows: of(c.key) }));
  const tp = pre.reduce((s, x) => s + sum(x.rows, 'easy_min'), 0);
  const tk = pre.reduce((s, x) => s + sum(x.rows, 'hard_min'), 0);
  return (
    <main className="doc">
      <div className="doc-bar no-print">
        <a className="btn" href="/admin">← Kembali ke Admin</a>
        <span className="grow small">Klik tombol di kanan, lalu di bagian Printer / Tujuan pilih <b>Simpan sebagai PDF</b>.</span>
        <PrintButton label="Simpan sebagai PDF" />
      </div>
      <header className="doc-head">
        <h1>{APP_NAME} — Data Admin</h1>
        <p>Trilogy Artisan · dicetak {fmtDateTime(new Date().toISOString())} oleh {u.name}</p>
      </header>

      <section>
        <h2>1. Akun</h2>
        <table>
          <thead><tr><th>No</th><th>Nama</th><th>Username</th><th>Peran</th><th>Divisi</th><th>Jabatan / skill</th><th>PIC</th><th>Status</th></tr></thead>
          <tbody>
            {users.map((x, i) => (
              <tr key={x.id}>
                <td>{i + 1}</td><td><b>{x.name}</b></td><td>{x.username}</td><td>{ROLES[x.role] || x.role}</td>
                <td>{x.division || '–'}</td><td>{x.job || '–'}</td><td>{x.producer ? 'Ya' : '–'}</td><td>{x.active ? 'Aktif' : 'Nonaktif'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="note">{users.filter((x) => x.active).length} akun aktif dari {users.length} akun. Password tidak ditampilkan.</p>
      </section>

      <section>
        <h2>2. Production type</h2>
        <table>
          <thead><tr><th>Production type</th><th>Track</th><th className="r">Durasi (menit)</th><th className="r">Durasi (jam)</th><th className="r">Revisi (menit / round)</th><th className="r">Total (jam)</th></tr></thead>
          <tbody>
            {types.map((x) => (
              <tr key={x.name}>
                <td><b>{x.name}</b></td><td>{x.track}</td>
                <td className="r">{Math.round(x.base_hours * 60)}</td><td className="r">{hrs(x.base_hours)}</td>
                <td className="r">{Math.round(x.rev_hours * 60)}</td><td className="r"><b>{Math.round(x.base_hours + x.rev_hours)}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="note">Total = durasi + revisi untuk 1 round revisi, dibulatkan ke jam terdekat. Dipakai untuk estimasi, workload, dan target produksi.</p>
      </section>

      <section className="brk">
        <h2>3. Rincian tahap pra-produksi (01–04)</h2>
        <h3>Master STP — Pre-Production</h3>
        <table>
          <thead><tr><th>Stage</th><th>Pemegang</th><th className="r">Production (mnt)</th><th className="r">Craft (mnt)</th></tr></thead>
          <tbody>
            {pre.map(({ c, rows }) => (
              <tr key={c.key}><td>{String(c.no).padStart(2, '0')}. {c.title}</td><td>{c.holder}</td><td className="r">{sum(rows, 'easy_min')}</td><td className="r">{sum(rows, 'hard_min')}</td></tr>
            ))}
            <tr className="tot"><td>Total menit</td><td></td><td className="r">{tp}</td><td className="r">{tk}</td></tr>
            <tr className="tot"><td>Total jam</td><td></td><td className="r">{jam(tp)}</td><td className="r">{jam(tk)}</td></tr>
          </tbody>
        </table>
        <h3>Satuan pengukuran</h3>
        <table>
          <thead><tr><th>Stage</th><th>Dihitung berdasarkan</th></tr></thead>
          <tbody>{STP_UNITS.map(([a, b]) => <tr key={a}><td>{a}</td><td>{b}</td></tr>)}</tbody>
        </table>
        {pre.map(({ c, rows }) => (
          <div className="blk" key={c.key}>
            <h3>{String(c.no).padStart(2, '0')}. {c.title} <span>— Pemegang: {c.holder}</span></h3>
            <p>{c.desc}</p>
            <Bd rows={rows} first="Activity" cols={['Production', 'Craft']} total="Total STP" />
            <p><b>Output:</b> {c.output}</p>
            <p><b>Definition of Done:</b></p>
            <ul>{c.dod.map((d) => <li key={d}>{d}</li>)}</ul>
          </div>
        ))}
      </section>

      <section className="brk">
        <h2>4. Rincian tahap produksi</h2>
        <p className="note">Menit per tahap. Total Easy dan Hard menjadi durasi production type terkait.</p>
        {BREAKDOWN_CATEGORIES.map((c, i) => (
          <div className="blk" key={c.key}>
            <h3>{String(i + 1).padStart(2, '0')}. {c.title} <span>— {c.track} Track</span></h3>
            <Bd rows={of(c.key)} first="Production stage" cols={['Easy', 'Hard']} total={`Total Production (${c.easy} / ${c.hard})`} />
            <p><b>Output:</b> {c.output}</p>
          </div>
        ))}
      </section>
    </main>
  );
}

function Bd({ rows, first, cols, total }: { rows: Row[]; first: string; cols: [string, string]; total: string }) {
  const te = sum(rows, 'easy_min');
  const th = sum(rows, 'hard_min');
  return (
    <table>
      <thead><tr><th>{first}</th><th className="r">{cols[0]} (mnt)</th><th className="r">{cols[1]} (mnt)</th></tr></thead>
      <tbody>
        {rows.map((r) => <tr key={r.id}><td>{r.stage}</td><td className="r">{r.easy_min}</td><td className="r">{r.hard_min}</td></tr>)}
        <tr className="tot"><td>{total}</td><td className="r">{te.toLocaleString('id-ID')} ({jam(te)} jam)</td><td className="r">{th.toLocaleString('id-ID')} ({jam(th)} jam)</td></tr>
      </tbody>
    </table>
  );
}
