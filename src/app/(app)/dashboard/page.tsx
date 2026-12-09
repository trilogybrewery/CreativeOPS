import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { FULL_HOURS_PER_DAY, IDEAL_UTILIZATION, STAGE_COLORS } from '@/lib/config';
import { availableMonths, dashboard, pickMonth } from '@/lib/reports';
import { seesReports } from '@/lib/tickets';
import { daysLate, fmtDate, fmtYm } from '@/lib/time';
import { n1, Pill, Tile, Topbar } from '@/components/ui';
import MonthSelect from '@/components/MonthSelect';

export const metadata = { title: 'Dashboard' };

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const u = await requireUser();
  if (!seesReports(u)) redirect('/board');
  const ym = await pickMonth((await searchParams).m);
  const d = await dashboard(ym);

  // Chart planned vs actual per minggu.
  const W = 560, H = 220, L = 34, B = 30, Tp = 10;
  const pw = W - L - 10, ph = H - B - Tp;
  const max = Math.max(1, ...d.weekRows.map((r) => Math.max(r.planned, r.actual)));
  const step = max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : max <= 100 ? 20 : 50;
  const top = Math.ceil(max / step) * step;
  const band = pw / d.weekRows.length;
  const ticks: number[] = [];
  for (let y = 0; y <= top; y += step) ticks.push(y);
  const bar = (x: number, v: number, bw: number) => {
    const bh = (v / top) * ph, yT = Tp + ph - bh, r = Math.min(4, bh);
    return `M${x} ${Tp + ph}V${yT + r}q0 -${r} ${r} -${r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${Tp + ph}z`;
  };
  const wmax = Math.max(...d.people.map((p) => p.total), (d.people[0]?.ideal || 1) * 1.15);
  const ideal = d.people[0]?.ideal || 0;
  const k = d.kpi;
  const acc = d.accuracy;
  // Aktual dibanding estimasi: selisih sampai 15% dianggap akurat.
  const accTone = (r: number) => (r > 1.15 ? { label: 'Lebih lama dari estimasi', tone: 'warn' } : r < 0.85 ? { label: 'Lebih cepat dari estimasi', tone: 'info' } : { label: 'Akurat', tone: 'good' });
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  // Utilisasi dibanding angka ideal 90%: terlalu rendah = kapasitas menganggur, di atas 100% = melebihi kapasitas.
  const util = k.utilization < 0.7 ? { label: 'Di bawah ideal', tone: 'info' } : k.utilization <= IDEAL_UTILIZATION ? { label: 'Ideal', tone: 'good' } : k.utilization <= 1 ? { label: 'Memakai cadangan', tone: 'warn' } : { label: 'Melebihi kapasitas', tone: 'crit' };

  return (
    <>
      <Topbar title={`Dashboard ${fmtYm(ym)}`} desc="Dihitung langsung dari ticket. Angka berubah begitu status ticket berubah.">
        <MonthSelect months={(await availableMonths()).map((m) => ({ value: m, label: fmtYm(m) }))} value={ym} />
      </Topbar>
      <div className="content">
        <div className="tiles">
          <Tile label="Total intake" value={d.total.intake} sub="ticket dengan deadline di bulan ini" />
          <Tile label="Planned output" value={n1(d.total.planned)} sub="jumlah asset diminta" />
          <Tile label="Actual output" value={n1(d.total.actual)} sub="jumlah asset selesai" />
          <Tile label="Achievement" value={`${Math.round(d.total.ach * 100)}%`} sub="actual ÷ planned" hl />
          <Tile label="Masih berjalan" value={d.open} sub={`${d.late.length} lewat deadline · ${d.slaLate} lewat SLA tahap`} />
        </div>
        <div className="grid2">
          <section className="panel">
            <div className="panel-h">
              <h3>Planned vs actual per minggu</h3>
              <div className="legend"><span><i style={{ background: '#2a78d6' }} />Planned</span><span><i style={{ background: '#eb6834' }} />Actual</span></div>
            </div>
            <div className="viz">
              <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Planned dan actual output per minggu, ${fmtYm(ym)}`}>
                {ticks.map((y) => {
                  const yy = Tp + ph - (y / top) * ph;
                  return <g key={y}><line className="gl" x1={L} x2={W - 10} y1={yy} y2={yy} /><text x={L - 6} y={yy + 4} textAnchor="end">{y}</text></g>;
                })}
                {d.weekRows.map((r, i) => {
                  const cx = L + band * i + band / 2, bw = Math.min(22, band / 3);
                  return (
                    <g key={r.name}>
                      <path d={bar(cx - bw - 1, r.planned, bw)} fill="#2a78d6"><title>{`${r.name} (${fmtDate(r.start)}–${fmtDate(r.end)}) · Planned: ${n1(r.planned)}`}</title></path>
                      <path d={bar(cx + 1, r.actual, bw)} fill="#eb6834"><title>{`${r.name} (${fmtDate(r.start)}–${fmtDate(r.end)}) · Actual: ${n1(r.actual)}`}</title></path>
                      <text x={cx} y={H - 10} textAnchor="middle">{r.name}</text>
                    </g>
                  );
                })}
              </svg>
            </div>
            <Link prefetch={false} className="small link" href={`/weekly?m=${ym}`}>Lihat tabel lengkap di Weekly AD</Link>
          </section>
          <section className="panel">
            <div className="panel-h"><h3>Jam produksi per orang</h3><span className="small muted">garis hitam = ideal {n1(ideal)} jam ({d.workdays} hari kerja × 7,2 jam)</span></div>
            <div className="wl">
              {d.people.map((p) => [
                <b key={p.name + 'n'}>{p.name}</b>,
                <div className="track" key={p.name + 't'} title={`${p.name}: ${n1(p.total)} jam dari ideal ${n1(p.ideal)} jam`}>
                  <div className="fill" style={{ width: `${(p.total / wmax) * 100}%` }} />
                  <div className="ideal" style={{ left: `${(p.ideal / wmax) * 100}%` }} />
                </div>,
                <div className="row" key={p.name + 's'}><span className="small muted num">{n1(p.total)} jam</span><Pill tone={p.status.tone}>{p.status.label}</Pill></div>,
              ])}
            </div>
            <span className="small muted">Jam = jumlah × durasi production type + revisi.</span>
          </section>
        </div>
        <section className="panel" id="kpi">
          <div className="panel-h">
            <h3>KPI kapasitas & kinerja tim</h3>
            <span className="small muted">ticket dengan deadline di {fmtYm(ym)} · angka ideal {pct(IDEAL_UTILIZATION)}</span>
          </div>
          <div className="tw">
            <table>
              <thead><tr><th>KPI</th><th className="r">Nilai</th><th>Hitungan</th><th>Status</th></tr></thead>
              <tbody>
                <tr>
                  <td><b>Manpower Capacity</b><br /><span className="small muted">kapasitas tim</span></td>
                  <td className="r num">{n1(k.capacity)} jam</td>
                  <td className="small">{k.teamSize} orang × {FULL_HOURS_PER_DAY} jam × {k.workdays} hari kerja. Ideal {pct(IDEAL_UTILIZATION)} = {n1(k.ideal)} jam.</td>
                  <td />
                </tr>
                <tr>
                  <td><b>Utilization Rate</b><br /><span className="small muted">penggunaan jam kerja</span></td>
                  <td className="r num">{pct(k.utilization)}</td>
                  <td className="small">{n1(k.used)} jam estimasi dari {n1(k.capacity)} jam kapasitas. Target {pct(IDEAL_UTILIZATION)}.</td>
                  <td><Pill tone={util.tone}>{util.label}</Pill></td>
                </tr>
                <tr>
                  <td><b>Capacity Buffer</b><br /><span className="small muted">ruang untuk pekerjaan mendadak</span></td>
                  <td className="r num">{n1(k.buffer)} jam</td>
                  <td className="small">{k.buffer >= 0 ? `Sisa sebelum menyentuh ${pct(IDEAL_UTILIZATION)}.` : `Sudah lewat angka ideal ${pct(IDEAL_UTILIZATION)}.`} Di luar itu ada cadangan {pct(1 - IDEAL_UTILIZATION)} = {n1(k.reserve)} jam.</td>
                  <td><Pill tone={k.buffer >= 0 ? 'good' : k.buffer >= -k.reserve ? 'warn' : 'crit'}>{k.buffer >= 0 ? 'Masih ada ruang' : k.buffer >= -k.reserve ? 'Memakai cadangan' : 'Melebihi kapasitas'}</Pill></td>
                </tr>
                <tr>
                  <td><b>Workload Distribution</b><br /><span className="small muted">pemerataan pekerjaan</span></td>
                  <td className="r num">{k.top && k.bottom ? `${pct(k.top.ratio)} – ${pct(k.bottom.ratio)}` : '—'}</td>
                  <td className="small">{k.top && k.bottom ? `Tertinggi ${k.top.name} (${n1(k.top.total)} jam), terendah ${k.bottom.name} (${n1(k.bottom.total)} jam), dibanding ideal ${n1(k.top.ideal)} jam per orang.` : 'Belum ada data per orang.'}</td>
                  <td>{k.top && k.bottom ? <Pill tone={k.top.ratio - k.bottom.ratio <= 0.3 ? 'good' : k.top.ratio - k.bottom.ratio <= 0.6 ? 'warn' : 'crit'}>{k.top.ratio - k.bottom.ratio <= 0.3 ? 'Merata' : k.top.ratio - k.bottom.ratio <= 0.6 ? 'Kurang merata' : 'Timpang'}</Pill> : null}</td>
                </tr>
                <tr>
                  <td><b>Task Completion Rate</b><br /><span className="small muted">penyelesaian pekerjaan</span></td>
                  <td className="r num">{pct(k.completion)}</td>
                  <td className="small">{k.done} dari {k.intake} ticket selesai.</td>
                  <td />
                </tr>
                <tr>
                  <td><b>On-Time Delivery</b><br /><span className="small muted">ketepatan deadline</span></td>
                  <td className="r num">{k.dueSoFar ? pct(k.onTimeRate) : '—'}</td>
                  <td className="small">{k.onTime} selesai tepat waktu dari {k.dueSoFar} ticket yang sudah selesai atau sudah lewat deadline.</td>
                  <td>{k.dueSoFar ? <Pill tone={k.onTimeRate >= 0.9 ? 'good' : k.onTimeRate >= 0.75 ? 'warn' : 'crit'}>{k.onTimeRate >= 0.9 ? 'Baik' : k.onTimeRate >= 0.75 ? 'Perlu perhatian' : 'Rendah'}</Pill> : null}</td>
                </tr>
                <tr>
                  <td><b>Revision Rate</b><br /><span className="small muted">efisiensi pengerjaan</span></td>
                  <td className="r num">{pct(k.revisionRate)}</td>
                  <td className="small">{k.revised} dari {k.intake} ticket pernah direvisi, total {k.revisions} kali revisi.</td>
                  <td />
                </tr>
                <tr>
                  <td><b>Estimated vs Actual Hours</b><br /><span className="small muted">akurasi estimasi</span></td>
                  <td className="r num">{acc.total.tickets ? pct(acc.total.ratio) : '—'}</td>
                  <td className="small">{acc.total.tickets ? `${n1(acc.total.act)} jam aktual dibanding ${n1(acc.total.est)} jam estimasi, dari ${acc.total.tickets} ticket yang jamnya sudah dicatat.` : 'Belum ada ticket yang jam aktualnya dicatat. PIC mengisinya saat submit ke QC.'}{acc.total.missing ? ` ${acc.total.missing} ticket belum dicatat.` : ''}</td>
                  <td>{acc.total.tickets ? <Pill tone={accTone(acc.total.ratio).tone}>{accTone(acc.total.ratio).label}</Pill> : null}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <span className="small muted">Jam terpakai adalah estimasi (jumlah × durasi production type + revisi), bukan jam yang dicatat PIC.</span>
        </section>
        <section className="panel" id="akurasi">
          <div className="panel-h">
            <h3>Estimasi vs jam aktual per orang</h3>
            <span className="small muted">jam aktual diisi PIC tiap submit ke QC · {fmtYm(ym)}</span>
          </div>
          <div className="tw">
            <table>
              <thead><tr><th>PIC</th><th className="r">Ticket tercatat</th><th className="r">Estimasi</th><th className="r">Aktual</th><th className="r">Selisih</th><th className="r">Aktual ÷ estimasi</th><th>Status</th><th className="r">Belum dicatat</th></tr></thead>
              <tbody>
                {[...acc.rows, acc.total].map((r, i) => {
                  const last = i === acc.rows.length;
                  const B = last ? 'b' : 'span';
                  return (
                    <tr key={r.name}>
                      <td><B>{r.name}</B></td>
                      <td className="r num"><B>{r.tickets}</B></td>
                      <td className="r num"><B>{r.tickets ? `${n1(r.est)} jam` : '—'}</B></td>
                      <td className="r num"><B>{r.tickets ? `${n1(r.act)} jam` : '—'}</B></td>
                      <td className="r num"><B>{r.tickets ? `${r.act - r.est > 0 ? '+' : ''}${n1(r.act - r.est)} jam` : '—'}</B></td>
                      <td className="r num"><B>{r.tickets && r.est ? pct(r.ratio) : '—'}</B></td>
                      <td>{r.tickets && r.est ? <Pill tone={accTone(r.ratio).tone}>{accTone(r.ratio).label}</Pill> : <span className="small muted">belum ada data</span>}</td>
                      <td className="r num">{r.missing ? <B>{r.missing} ticket</B> : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <span className="small muted">100% = pengerjaan persis sesuai estimasi. Di atas 100% berarti lebih lama dari estimasi. "Belum dicatat" = ticket yang sudah lewat Production tanpa jam aktual (ticket sebelum fitur ini ada, atau data tracker lama, tidak punya jam aktual).</span>
        </section>
        <section className="panel">
          <div className="panel-h"><h3>Posisi ticket di workflow</h3><span className="small muted">yang masih berjalan, semua periode</span></div>
          <div className="pipe">
            {d.pipeline.map((p, i) => (
              <Link prefetch={false} key={p.name} href={`/tracker?stage=${i + 1}`} style={{ borderTopColor: STAGE_COLORS[i] }}>
                <b className="num">{p.n}</b><span>{i + 1}. {p.name}</span>
              </Link>
            ))}
          </div>
        </section>
        <section className="panel">
          <div className="panel-h"><h3>Perlu perhatian</h3><span className="small muted">{d.late.length} ticket lewat deadline</span></div>
          {d.late.length ? (
            <ul className="plain">
              {d.late.slice(0, 10).map((t) => (
                <li key={t.id}>
                  <span><Link prefetch={false} className="link" href={`/tickets/${t.id}`}>#{t.id} {t.title}</Link><br /><span className="small muted">{t.pic_name || 'belum ada PIC'} · deadline {fmtDate(t.deadline)}</span></span>
                  <Pill tone="crit">telat {daysLate(t.deadline)} hari</Pill>
                </li>
              ))}
            </ul>
          ) : <div className="empty">Tidak ada ticket yang telat.</div>}
          {d.late.length > 10 ? <Link prefetch={false} className="small link" href="/tracker?status=late">Lihat semua {d.late.length}</Link> : null}
        </section>
      </div>
    </>
  );
}
