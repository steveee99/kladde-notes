import { useEffect } from 'react';
import { AlertTriangle, Briefcase, CalendarCheck, CalendarRange, Check, Inbox, Lightbulb, Network, Settings, Target, Unlink } from '../lib/icons';
import { bucketOf, buildReview, isHiddenPath, projectTitleOfMeta } from '@kladde/shared';
import { useVault, vault } from '../data/vault';
import { onlineGraph, useOnlineGraph } from '../data/onlineGraph';
import { locale, tl, useLang } from '../lib/i18n';
import { navigate } from '../lib/router';
import { useReadOnly } from '../lib/readOnly';
import { openThisPeriod } from './PeriodicNoteBar';
import { PageBody, PageHeader } from './PageHeader';
import { collectTasks } from './TaskParts';

export const REVIEW_KEY = 'lastReview';
const WEEK = 7 * 86_400_000;

/** Only when the opt-in weekly review is enabled and the last one is more than a week ago */
export function reviewDue(): boolean {
  if (!vault.features().review.enabled) return false;
  const last = vault.setting<number>(REVIEW_KEY);
  return !last || last < Date.now() - WEEK;
}

function Section({ icon: Icon, title, count, ok, children }: { icon: typeof Inbox; title: string; count: number; ok: string; children?: React.ReactNode }) {
  return (
    <section className="card p-5 anim-fade-up">
      <h2 className="mb-2 flex items-center gap-2 font-medium">
        <Icon size={18} className={`shrink-0 ${count ? 'text-warn' : 'text-ok'}`} />
        <span className="min-w-0 flex-1">{title}</span>
        <span className={`chip ml-auto shrink-0 ${count ? 'text-warn' : 'text-ok'}`}>{count || <Check size={12} />}</span>
      </h2>
      {count ? children : <p className="text-sm text-on-surface-variant">{ok}</p>}
    </section>
  );
}

function NoteLinks({ ids }: { ids: string[] }) {
  const rc = vault.roleConfig();
  return (
    <ul className="flex flex-wrap gap-1.5">
      {ids.map((id) => {
        const n = vault.get(id);
        return n ? (
          <li key={id} className="max-w-full">
            <button className="chip max-w-full px-3 py-1" onClick={() => navigate(`/n/${id}`)}>
              <span className="truncate">{projectTitleOfMeta(n.path, n.meta, rc)}</span>
            </button>
          </li>
        ) : null;
      })}
    </ul>
  );
}

/** Weekly review (GTD/PARA style): empty the inbox, give every project a next step, look after areas and Zettel */
export function ReviewView() {
  const version = useVault();
  const lang = useLang();
  const loc = locale(lang);
  const locked = useReadOnly();
  const features = vault.features();
  const graphState = useOnlineGraph();
  useEffect(() => {
    if (vault.online && features.review.enabled) onlineGraph.want();
  }, [features.review.enabled, version]);
  if (!features.review.enabled) {
    return (
      <PageBody className="max-w-[960px] !mx-0">
        <div className="card max-w-lg space-y-4 p-5 anim-fade-up">
          <div className="flex items-center gap-2 text-lg font-medium">
            <CalendarCheck size={20} className="shrink-0 text-primary" />
            {tl(lang, 'review.optInTitle')}
          </div>
          <p className="text-sm text-on-surface-variant">{tl(lang, 'review.optInDesc')}</p>
          <div className="flex flex-wrap gap-2">
            {!locked && (
              <button className="btn-primary" onClick={() => void vault.updateFeatures({ ...features, review: { enabled: true } })}>
                {tl(lang, 'review.enableBtn')}
              </button>
            )}
            <button className="btn-outlined" onClick={() => navigate('/settings')}>
              <Settings size={16} /> {tl(lang, 'daily.openSettings')}
            </button>
          </div>
        </div>
      </PageBody>
    );
  }
  const own = vault.list().filter((n) => n.access === 'owner' && !isHiddenPath(n.path));
  const ownIds = new Set(own.map((n) => n.id));
  const today = new Date();
  const overdueTasks = vault.online
    ? collectTasks(version).filter((tk) => ownIds.has(tk.noteId) && !tk.done && bucketOf(tk, today) === 'overdue').length
    : undefined;
  let isOrphan: ((id: string) => boolean) | undefined;
  if (vault.online && graphState.data) {
    const connected = new Set<string>();
    for (const e of graphState.data.edges) {
      if (ownIds.has(e.source) && ownIds.has(e.target)) {
        connected.add(e.source);
        connected.add(e.target);
      }
    }
    isOrphan = (id) => !connected.has(id);
  }
  const r = buildReview(
    own.map((n) => vault.full(n.id) ?? n),
    Date.now(),
    30,
    vault.roleConfig(),
    {
      orphanExcludeFolders: features.daily.enabled ? [features.daily.folder] : [],
      ...(overdueTasks !== undefined ? { overdueTasks } : {}),
      ...(isOrphan ? { isOrphan } : {}),
    }
  );
  const ORPHANS_SHOWN = 24;
  const last = vault.setting<number>(REVIEW_KEY);
  return (
    <div>
      <PageHeader
        title={tl(lang, 'review.title')}
        subtitle={last ? tl(lang, 'review.lastDone', { date: new Date(last).toLocaleDateString(loc, { dateStyle: 'full' }) }) : tl(lang, 'review.neverDone')}
      />
      <PageBody className="max-w-[960px] space-y-4 !mx-0">

      {features.weekly.enabled && (
        <section className="card flex flex-wrap items-center gap-3 p-5 anim-fade-up" data-review-week>
          <CalendarRange size={18} className="shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <h2 className="text-title-m text-strong">{tl(lang, 'review.weekNoteTitle')}</h2>
            <p className="text-sm text-on-surface-variant">{tl(lang, 'review.weekNoteHint')}</p>
          </div>
          <button className="btn-tonal px-4" disabled={locked && !vault.findPeriodicNote('week')} onClick={() => void openThisPeriod('week')}>
            {tl(lang, vault.findPeriodicNote('week') ? 'review.weekNoteOpen' : 'review.weekNoteCreate')}
          </button>
        </section>
      )}

      <Section icon={Inbox} title={tl(lang, 'review.inboxTitle')} count={r.inbox.length} ok={tl(lang, 'review.inboxOk')}>
        <button className="btn-primary px-4" onClick={() => navigate('/inbox')}>
          {tl(lang, 'review.inboxAction', { n: r.inbox.length })}
        </button>
      </Section>

      <Section icon={AlertTriangle} title={tl(lang, 'review.overdueTitle')} count={r.overdueTasks} ok={tl(lang, 'review.overdueOk')}>
        <button className="btn-outlined px-4" onClick={() => navigate('/')}>
          {tl(lang, 'review.overdueAction')}
        </button>
      </Section>

      {features.para.enabled && (
        <>
          <Section icon={Briefcase} title={tl(lang, 'review.projectsTitle')} count={r.projectsWithoutNextStep.length} ok={tl(lang, 'review.projectsOk')}>
            <p className="mb-2 text-sm text-on-surface-variant">{tl(lang, 'review.projectsHint')}</p>
            <NoteLinks ids={r.projectsWithoutNextStep.map((p) => p.id)} />
          </Section>

          <Section icon={Target} title={tl(lang, 'review.areasTitle')} count={r.staleAreas.length} ok={tl(lang, 'review.areasOk')}>
            <ul className="flex flex-wrap gap-1.5">
              {r.staleAreas.map((a) => (
                <li key={a.name} className="chip max-w-full px-3 py-1">
                  <span className="truncate">{a.name} · {tl(lang, 'review.areasSince', { date: new Date(a.updatedAt).toLocaleDateString(loc) })}</span>
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}

      {features.zettel.enabled && (
        <>
          <Section icon={Lightbulb} title={tl(lang, 'review.fleetingTitle')} count={r.oldFleeting.length} ok={tl(lang, 'review.fleetingOk')}>
            <p className="mb-2 text-sm text-on-surface-variant">{tl(lang, 'review.fleetingHint')}</p>
            <NoteLinks ids={r.oldFleeting} />
          </Section>

          <Section icon={Unlink} title={tl(lang, 'review.orphansTitle')} count={r.orphanZettel.length} ok={tl(lang, 'review.orphansOk')}>
            <NoteLinks ids={r.orphanZettel} />
          </Section>
        </>
      )}

      <Section icon={Unlink} title={tl(lang, 'review.orphanNotesTitle')} count={r.orphanNotes.length} ok={tl(lang, 'review.orphanNotesOk')}>
        <p className="mb-2 text-sm text-on-surface-variant">{tl(lang, 'review.orphanNotesHint')}</p>
        <NoteLinks ids={r.orphanNotes.slice(0, ORPHANS_SHOWN)} />
        <button className="btn-text mt-2" onClick={() => navigate('/graph?orphans=1')}>
          <Network size={18} /> {tl(lang, 'review.orphanNotesMore', { n: r.orphanNotes.length })}
        </button>
      </Section>

      <button
        className="btn-primary w-full py-3"
        onClick={() => {
          void vault.setSetting(REVIEW_KEY, Date.now());
          navigate('/');
        }}
      >
        <CalendarCheck size={18} /> {tl(lang, 'review.finishBtn')}
      </button>
      </PageBody>
    </div>
  );
}
