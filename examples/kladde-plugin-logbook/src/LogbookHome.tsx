import type { PluginHomeWidgetProps, PluginTone } from '@kladde/plugin-api/client';
import { useKladde } from '@kladde/plugin-api/client';

const WEEK = 7 * 24 * 3600 * 1000;
const TONES: Record<string, PluginTone> = { good: 'green', okay: 'amber', bad: 'red' };

/** The logbook's box on the home screen (plugin API 1.6): entries of the last week and their moods */
export function LogbookHome({ compact }: PluginHomeWidgetProps) {
  const { ui, t, useCockpitSource } = useKladde();
  const { rows, loading, problem } = useCockpitSource('plugin:logbook:entries', { mood: 'all', limit: 50 });
  if (problem) return <p className="px-3.5 py-4 text-body-s text-amber">{t({ de: 'Das Logbuch ist gerade nicht erreichbar.', en: 'The logbook is not available right now.' })}</p>;
  if (loading && !rows.length) return <ui.Loading />;
  const recent = rows.filter((r) => typeof r.values.at === 'number' && Date.now() - r.values.at < WEEK);
  if (!recent.length) return <ui.Empty text={{ de: 'Diese Woche noch kein Eintrag.', en: 'No entry this week yet.' }} />;
  const moods = new Map<string, number>();
  for (const r of recent) {
    const mood = String(r.values.mood ?? 'neutral');
    moods.set(mood, (moods.get(mood) ?? 0) + 1);
  }
  return (
    <div>
      <ui.Count value={recent.length} label={t({ de: 'Einträge in 7 Tagen', en: 'entries in 7 days' })} tone="accent" icon="info" />
      {!compact && <ui.Pie label={t({ de: 'Stimmungen', en: 'Moods' })} data={[...moods].map(([label, value]) => ({ label, value, tone: TONES[label] }))} />}
    </div>
  );
}
