import { toDateString } from '@kladde/shared';
import { vault } from '../data/vault';
import { navigate } from '../lib/router';
import { locale, t, useLang } from '../lib/i18n';
import type { TaskRow } from './TaskParts';

/** Monday of the week that contains `day` (ISO weeks start on Monday) */
function mondayOf(day: Date): Date {
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/**
 * "This week" on Home: the seven days of the current week with a dot where open tasks are due, and the next few of
 * them below. A day opens its daily note when there is one, otherwise the calendar (or the task page).
 */
export function WeekStrip({ tasks }: { tasks: TaskRow[] }) {
  const lang = useLang();
  const today = new Date();
  const todayStr = toDateString(today);
  const monday = mondayOf(today);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return d;
  });
  const sunday = toDateString(days[6]);
  const byDay = new Map<string, number>();
  for (const tk of tasks) if (tk.due && !tk.done) byDay.set(tk.due, (byDay.get(tk.due) ?? 0) + 1);
  const later = tasks
    .filter((tk) => !tk.done && tk.due && tk.due > todayStr && tk.due <= sunday)
    .sort((a, b) => (a.due! < b.due! ? -1 : a.due! > b.due! ? 1 : 0))
    .slice(0, 3);
  const loc = locale(lang);
  const features = vault.features();
  const open = (d: Date) => {
    const daily = features.daily.enabled ? vault.findDailyNote(d) : undefined;
    if (daily) navigate(`/n/${daily.id}`);
    else navigate(features.calendarView.enabled ? '/calendar' : '/tasks');
  };
  const range = `${days[0].toLocaleDateString(loc, { day: 'numeric' })}.–${days[6].toLocaleDateString(loc, { day: 'numeric', month: 'short' })}`;

  return (
    <div>
      <ol className="grid grid-cols-7 gap-1 px-3.5 pt-3" aria-label={t('home.weekRange', { range })}>
        {days.map((d) => {
          const key = toDateString(d);
          const n = byDay.get(key) ?? 0;
          const isToday = key === todayStr;
          const name = d.toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long' });
          return (
            <li key={key} className="flex flex-col items-center gap-1">
              <span aria-hidden className={`font-mono text-[10.5px] ${isToday ? 'text-acc' : 'text-faint'}`}>
                {d.toLocaleDateString(loc, { weekday: 'short' }).replace('.', '')}
              </span>
              <button
                type="button"
                onClick={() => open(d)}
                aria-current={isToday ? 'date' : undefined}
                aria-label={n ? `${name}: ${t(n === 1 ? 'home.weekTaskOne' : 'home.weekTasks', { n })}` : name}
                className={`relative flex h-8 w-full items-center justify-center rounded-md border font-mono text-[12px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-acc ${
                  isToday ? 'border-acc-line bg-acc-bg text-acc-hi' : 'border-line bg-panel text-soft hover:border-line2 hover:text-text'
                }`}
              >
                {d.getDate()}
                {n > 0 && <span aria-hidden className={`absolute bottom-1 h-1 w-1 rounded-full ${key < todayStr ? 'bg-red' : isToday ? 'bg-amber' : 'bg-violet'}`} />}
              </button>
            </li>
          );
        })}
      </ol>
      {later.length > 0 ? (
        <ul className="px-3.5 pb-1 pt-2.5">
          {later.map((tk) => (
            <li key={`${tk.noteId}:${tk.line}`} className="flex min-w-0 items-baseline gap-2 py-0.5 text-body-s text-muted">
              <span className="w-6 shrink-0 font-mono text-[11px] text-violet">
                {new Date(`${tk.due}T12:00:00`).toLocaleDateString(loc, { weekday: 'short' }).replace('.', '')}
              </span>
              <button type="button" className="min-w-0 truncate text-left hover:text-text" onClick={() => navigate(`/n/${tk.noteId}?line=${tk.line + 1}`)}>
                {tk.text || t('home.taskEmpty')}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3.5 pb-1 pt-2.5 text-body-s text-muted">{t('home.weekNothing')}</p>
      )}
    </div>
  );
}
