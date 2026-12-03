import { redirect } from 'next/navigation';
import { mergeProjectAction, resetPasswordAction, saveBreakdownAction, saveTypeAction, saveUserAction } from '../../actions';
import { requireUser } from '@/lib/auth';
import { db, Row } from '@/lib/db';
import { BREAKDOWN_CATEGORIES, DIVISIONS, PRE_CATEGORIES, ROLES } from '@/lib/config';
import { projectNames } from '@/lib/tickets';
import { Topbar } from '@/components/ui';

const hrs = (h: number) => (Math.round(h * 10) / 10).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const metadata = { title: 'Admin' };

const ERR: Record<string, string> = {
  invalid: 'Data belum lengkap atau tidak valid. Username hanya huruf kecil, angka, titik, strip. Requester wajib punya divisi.',
  taken: 'Username itu sudah dipakai.',
  short: 'Password minimal 8 karakter.',
};

function UserFields({ x, f }: { x?: Row; f: string }) {
  return (
    <>
      <td><input form={f} className="field" style={{ minWidth: 120 }} name="name" defaultValue={x?.name || ''} placeholder="Nama" required aria-label="Nama" /></td>
      <td><input form={f} className="field" style={{ minWidth: 100 }} name="username" defaultValue={x?.username || ''} placeholder="username" required aria-label="Username" /></td>
      <td>
        <select form={f} className="field" style={{ minWidth: 150 }} name="role" defaultValue={x?.role || 'requester'} aria-label="Peran">
          {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </td>
      <td>
        <select form={f} className="field" style={{ minWidth: 150 }} name="division" defaultValue={x?.division || ''} aria-label="Divisi">
          <option value="">(bukan requester)</option>
          {DIVISIONS.map((d) => <option key={d}>{d}</option>)}
        </select>
      </td>
      <td><input form={f} className="field" style={{ minWidth: 140 }} name="job" defaultValue={x?.job || ''} placeholder="Jabatan / skill" aria-label="Jabatan" /></td>
      <td><label className="row small" style={{ flexWrap: 'nowrap' }}><input form={f} type="checkbox" name="producer" defaultChecked={!!x?.producer} /> PIC</label></td>
    </>
  );
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ e?: string; ok?: string }> }) {
  const u = await requireUser();
  if (u.role !== 'admin') redirect('/board');
  const sp = await searchParams;
  const users = db().prepare('SELECT * FROM users ORDER BY active DESC, id').all() as Row[];
  const types = db().prepare('SELECT * FROM production_types ORDER BY sort').all() as Row[];
  const breakdown = db().prepare('SELECT * FROM production_breakdown ORDER BY category, sort, id').all() as Row[];
  const names = projectNames();
  return (
    <>
      <Topbar title="Admin" desc="Kelola akun, production type, dan nama project." />
      <div className="content">
        {sp.ok ? <div className="alert good">Tersimpan.</div> : null}
        {sp.e && ERR[sp.e] ? <div className="alert crit">{ERR[sp.e]}</div> : null}
        <section className="panel">
          <div className="panel-h"><h3>Akun</h3><span className="small muted">Akun baru dan hasil reset wajib ganti password saat login pertama.</span></div>
          <div className="tw">
            <table>
              <thead><tr><th>Nama</th><th>Username</th><th>Peran</th><th>Divisi</th><th>Jabatan</th><th>PIC</th><th>Aktif</th><th></th><th>Reset password</th></tr></thead>
              <tbody>
                {users.map((x) => (
                  <tr key={x.id}>
                    <UserFields x={x} f={`u${x.id}`} />
                    <td><label className="row small" style={{ flexWrap: 'nowrap' }}><input form={`u${x.id}`} type="checkbox" name="active" defaultChecked={!!x.active} /> aktif</label></td>
                    <td>
                      <form id={`u${x.id}`} action={saveUserAction}>
                        <input type="hidden" name="uid" value={x.id} />
                        <button className="btn sm">Simpan</button>
                      </form>
                    </td>
                    <td>
                      <form action={resetPasswordAction} className="row" style={{ flexWrap: 'nowrap' }}>
                        <input type="hidden" name="uid" value={x.id} />
                        <input className="field" style={{ width: 150 }} name="password" type="text" minLength={8} placeholder="password sementara" aria-label={`Password sementara untuk ${x.name}`} required />
                        <button className="btn sm">Reset</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>Tambah akun</h3>
          <div className="tw"><table><tbody><tr>
            <UserFields f="unew" />
            <td><input form="unew" className="field" style={{ width: 160 }} name="password" type="text" minLength={8} placeholder="password awal" aria-label="Password awal" required /></td>
            <td><form id="unew" action={saveUserAction}><button className="btn pri sm">Tambah</button></form></td>
          </tr></tbody></table></div>
        </section>
        <section className="panel">
          <div className="panel-h"><h3>Production type</h3><span className="small muted">Total = durasi + revisi untuk 1 round revisi, dibulatkan ke jam terdekat. Dipakai untuk estimasi, workload, dan SLA produksi.</span></div>
          <div className="tw">
            <table className="mid">
              <thead><tr><th>Production type</th><th>Track</th><th className="r">Durasi (menit)</th><th className="r">Durasi (jam)</th><th className="r">Revisi (menit / round)</th><th className="r">Total (jam)</th><th></th></tr></thead>
              <tbody>
                {types.map((x, i) => (
                  <tr key={x.name}>
                    <td><b>{x.name}</b></td>
                    <td><select form={`t${i}`} className="field" name="track" defaultValue={x.track} aria-label="Track"><option>Production</option><option>Craft</option></select></td>
                    <td className="r"><input form={`t${i}`} className="field num" style={{ width: 90 }} name="base_min" type="number" step="1" min="1" defaultValue={Math.round(x.base_hours * 60)} aria-label="Durasi (menit)" /></td>
                    <td className="r num">{hrs(x.base_hours)}</td>
                    <td className="r"><input form={`t${i}`} className="field num" style={{ width: 90 }} name="rev_min" type="number" step="1" min="0" defaultValue={Math.round(x.rev_hours * 60)} aria-label="Revisi (menit per round)" /></td>
                    <td className="r num" title={`${Math.round((x.base_hours + x.rev_hours) * 60)} menit`}><b>{Math.round(x.base_hours + x.rev_hours)}</b></td>
                    <td><form id={`t${i}`} action={saveTypeAction}><input type="hidden" name="name" value={x.name} /><button className="btn sm">Simpan</button></form></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>Tambah production type</h3>
          <form action={saveTypeAction} className="row">
            <input className="field" style={{ width: 220 }} name="name" placeholder="Nama, mis. Motion Easy" required aria-label="Nama type" />
            <select className="field" style={{ width: 'auto' }} name="track" aria-label="Track"><option>Production</option><option>Craft</option></select>
            <input className="field num" style={{ width: 150 }} name="base_min" type="number" step="1" min="1" placeholder="durasi (menit)" required aria-label="Durasi (menit)" />
            <input className="field num" style={{ width: 170 }} name="rev_min" type="number" step="1" min="0" placeholder="revisi (menit / round)" required aria-label="Revisi (menit per round)" />
            <button className="btn pri sm">Tambah</button>
          </form>
        </section>
        <section className="panel" id="rincian-pra">
          <div className="panel-h">
            <h3>Rincian tahap pra-produksi (01–04)</h3>
            <span className="small muted">Menit per aktivitas untuk Production Track dan Craft Track. Acuan waktu saja, tidak mengubah durasi production type.</span>
          </div>
          <div className="bd-grid">
            {PRE_CATEGORIES.map((c) => (
              <div className="bd" key={c.key} id={`rincian-${c.key}`}>
                <h4>{String(c.no).padStart(2, '0')}. {c.title} <span className="muted">— Pemegang: {c.holder}</span></h4>
                <p className="small muted">{c.desc}</p>
                <BdTable c={c} title={c.title} rows={breakdown.filter((r) => r.category === c.key)} first="Activity" cols={['Production', 'Craft']} totalLabel="Total STP" addLabel="Tambah aktivitas…" />
                <p className="small"><b>Output:</b> {c.output}</p>
                <div className="small"><b>Definition of Done:</b><ul className="bd-dod">{c.dod.map((d) => <li key={d}>{d}</li>)}</ul></div>
              </div>
            ))}
          </div>
        </section>
        <section className="panel" id="rincian">
          <div className="panel-h">
            <h3>Rincian tahap produksi</h3>
            <span className="small muted">Menit per tahap. Total Easy dan Hard otomatis menjadi durasi production type terkait di tabel atas.</span>
          </div>
          <div className="bd-grid">
            {BREAKDOWN_CATEGORIES.map((c, ci) => (
              <div className="bd" key={c.key} id={`rincian-${c.key}`}>
                <h4>{String(ci + 1).padStart(2, '0')}. {c.title} <span className="muted">— {c.track} Track</span></h4>
                <BdTable c={c} title={c.title} rows={breakdown.filter((r) => r.category === c.key)} first="Production stage" cols={['Easy', 'Hard']} totalLabel="Total Production" totalNote={`${c.easy} / ${c.hard}`} addLabel="Tambah tahap…" />
                <p className="small"><b>Output:</b> {c.output}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <div className="panel-h"><h3>Gabungkan nama project</h3><span className="small muted">Karena nama project diketik bebas, ejaan yang dobel bisa disatukan di sini.</span></div>
          <form action={mergeProjectAction} className="row">
            <select className="field" style={{ width: 'auto' }} name="from" required aria-label="Nama yang dihapus">{names.map((n) => <option key={n}>{n}</option>)}</select>
            <span className="muted">digabung ke</span>
            <select className="field" style={{ width: 'auto' }} name="to" required aria-label="Nama yang dipertahankan">{names.map((n) => <option key={n}>{n}</option>)}</select>
            <button className="btn sm">Gabungkan</button>
          </form>
        </section>
      </div>
    </>
  );
}

/** Tabel rincian menit per tahap / aktivitas, bisa diedit, dengan baris total. */
function BdTable({ c, title, rows, first, cols, totalLabel, totalNote, addLabel }: {
  c: { key: string }; title: string; rows: Row[]; first: string; cols: [string, string];
  totalLabel: string; totalNote?: string; addLabel: string;
}) {
  const te = rows.reduce((s, r) => s + r.easy_min, 0);
  const th = rows.reduce((s, r) => s + r.hard_min, 0);
  return (
    <div className="tw">
      <table className="mid">
        <thead><tr><th>{first}</th><th className="r">{cols[0]} (mnt)</th><th className="r">{cols[1]} (mnt)</th><th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><input form={`b${r.id}`} className="field" name="stage" defaultValue={r.stage} required aria-label="Nama tahap" /></td>
              <td className="r"><input form={`b${r.id}`} className="field num" style={{ width: 64 }} name="easy" type="number" min="0" step="1" defaultValue={r.easy_min} aria-label={`${r.stage} ${cols[0]} (menit)`} /></td>
              <td className="r"><input form={`b${r.id}`} className="field num" style={{ width: 64 }} name="hard" type="number" min="0" step="1" defaultValue={r.hard_min} aria-label={`${r.stage} ${cols[1]} (menit)`} /></td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>
                <form id={`b${r.id}`} action={saveBreakdownAction} style={{ display: 'inline' }}>
                  <input type="hidden" name="id" value={r.id} /><input type="hidden" name="category" value={c.key} />
                  <button className="btn sm">Simpan</button>
                </form>{' '}
                <form action={saveBreakdownAction} style={{ display: 'inline' }}>
                  <input type="hidden" name="id" value={r.id} /><input type="hidden" name="category" value={c.key} /><input type="hidden" name="delete" value="1" />
                  <button className="btn sm" title={`Hapus tahap ${r.stage}`} aria-label={`Hapus tahap ${r.stage}`}>Hapus</button>
                </form>
              </td>
            </tr>
          ))}
          <tr className="bd-total">
            <td><b>{totalLabel}</b>{totalNote ? <span className="small muted"> ({totalNote})</span> : null}</td>
            <td className="r num"><b>{te.toLocaleString('id-ID')}</b></td>
            <td className="r num"><b>{th.toLocaleString('id-ID')}</b></td>
            <td></td>
          </tr>
          <tr>
            <td><input form={`bn-${c.key}`} className="field" name="stage" placeholder={addLabel} required aria-label={`Tahap baru ${title}`} /></td>
            <td className="r"><input form={`bn-${c.key}`} className="field num" style={{ width: 64 }} name="easy" type="number" min="0" step="1" placeholder="0" required aria-label={`${cols[0]} (menit)`} /></td>
            <td className="r"><input form={`bn-${c.key}`} className="field num" style={{ width: 64 }} name="hard" type="number" min="0" step="1" placeholder="0" required aria-label={`${cols[1]} (menit)`} /></td>
            <td className="r"><form id={`bn-${c.key}`} action={saveBreakdownAction}><input type="hidden" name="category" value={c.key} /><button className="btn pri sm">Tambah</button></form></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
