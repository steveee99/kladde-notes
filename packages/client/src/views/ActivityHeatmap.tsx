import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarDays, Maximize2, Settings } from '../lib/icons';
import { computeHeatmapData, HeatmapCell, HeatmapRange, isHiddenPath, parseDate } from '@kladde/shared';
import { useVault, vault } from '../data/vault';
import { heatmapWeekdayLabels, locale, tl, useLang } from '../lib/i18n';
import { useReadOnly } from '../lib/readOnly';
import { navigate } from '../lib/router';
import { Dropdown, DropdownOption } from './Dropdown';
import { CalendarPlanner } from './CalendarPlanner';
import { PageBody, PageHeader } from './PageHeader';

/** Cells grow to fill the card width; below MIN the grid scrolls horizontally. */
const MIN_CELL_PX = 12;
const MAX_CELL_PX = 32;
const LABEL_COL_PX = 20 + 8; // weekday label width + gap to the grid

/**
 * GitHub-style activity heatmap calendar.
 * Day cells only open/create Daily Notes when Daily Notes are active (`features.daily.enabled`).
 */
export function ActivityHeatmap({
  embedded = false,
  renderBox,
}: {
  embedded?: boolean;
  renderBox?: (parts: { badge: string; controls: ReactNode; body: ReactNode }) => ReactNode;
}) {
  const version = useVault();
  const lang = useLang();
  const loc = locale(lang);
  const locked = useReadOnly();
  const { daily } = vault.features();
  const [period, setPeriod] = useState<string>('rolling');
  const [inspectCell, setInspectCell] = useState<HeatmapCell | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [availWidth, setAvailWidth] = useState(0);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setAvailWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const infoDateFmt = useMemo(() => new Intl.DateTimeFormat(loc, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }), [loc]);
  const weekdayLabels = heatmapWeekdayLabels(lang);

  const formatActivityText = useCallback(
    (cell: HeatmapCell): string => {
      const dateLabel = infoDateFmt.format(parseDate(cell.date));
      const countLabel =
        cell.count === 0
          ? tl(lang, 'heatmap.emptyActivity')
          : cell.count === 1
            ? tl(lang, 'heatmap.oneNote')
            : tl(lang, 'heatmap.manyNotes', { n: cell.count });
      return `${dateLabel}: ${countLabel}${cell.hasDaily ? tl(lang, 'heatmap.hasDailySuffix') : ''}`;
    },
    [infoDateFmt, lang]
  );

  const range: HeatmapRange = useMemo(() => {
    if (period.startsWith('year:')) {
      const year = Number(period.slice(5));
      if (Number.isFinite(year)) return { mode: 'year', year };
    }
    return { mode: 'rolling' };
  }, [period]);

  const ownNotes = useMemo(
    () => vault.list().filter((n) => n.access === 'owner' && !isHiddenPath(n.path)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version]
  );

  const data = useMemo(
    () => computeHeatmapData(ownNotes, daily, range, new Date(), lang),
    [ownNotes, daily.folder, daily.format, range, lang]
  );

  const periodOptions: DropdownOption[] = useMemo(
    () => [
      { value: 'rolling', label: tl(lang, 'heatmap.rolling12m') },
      ...data.availableYears.map((y) => ({ value: `year:${y}`, label: String(y) })),
    ],
    [data.availableYears, lang]
  );

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || range.mode !== 'rolling') return;
    el.scrollLeft = el.scrollWidth;
  }, [range.mode, data.weeks.length]);

  const openDay = async (dateStr: string) => {
    if (!daily.enabled) return;
    if (!locked) {
      const note = await vault.openDailyNote(dateStr);
      navigate(`/n/${note.id}`);
      return;
    }
    const existing = vault.findDailyNote(dateStr);
    if (existing) navigate(`/n/${existing.id}`);
    else navigate(`/daily/${dateStr}`);
  };

  const weekCount = Math.max(1, data.weeks.length);
  // Gap grows a little on wide cards so larger squares keep a balanced rhythm
  const gapPx = (availWidth - LABEL_COL_PX) / weekCount >= 23 ? 4 : 3;
  const fitCell = Math.floor((availWidth - LABEL_COL_PX + gapPx) / weekCount - gapPx);
  const cellPxFinal = Math.max(MIN_CELL_PX, Math.min(MAX_CELL_PX, fitCell));
  const colStep = cellPxFinal + gapPx;
  const gridWidth = Math.max(1, weekCount * colStep - gapPx);
  const cellStyle = { width: `${cellPxFinal}px`, height: `${cellPxFinal}px`, borderRadius: `${Math.max(3, Math.round(cellPxFinal / 5))}px` };
  const labelFontPx = cellPxFinal >= 18 ? 11 : 10;
  const activeBadgeText =
    data.activeDays === 1 ? tl(lang, 'heatmap.activeDaySingle') : tl(lang, 'heatmap.activeDays', { n: data.activeDays });

  const controls = (
    <>
      <Dropdown
        variant="chip"
        value={period}
        options={periodOptions}
        onChange={setPeriod}
        aria-label={tl(lang, 'heatmap.periodAria')}
      />
      {(embedded || renderBox) && (
        <button
          type="button"
          className="btn-icon h-7 w-7 shrink-0"
          title={tl(lang, 'heatmap.openFullTitle')}
          aria-label={tl(lang, 'heatmap.openFullTitle')}
          onClick={() => navigate('/calendar')}
        >
          <Maximize2 size={15} />
        </button>
      )}
    </>
  );

  const gridAndLegend = (
    <>
      <div ref={scrollRef} className={`overflow-x-auto pb-1 scrollbar-thin ${embedded && !renderBox ? 'px-3.5' : ''}`} onMouseLeave={() => setInspectCell(null)}>
        <div className="inline-flex min-w-max items-start gap-2">
          <div
            className="flex shrink-0 flex-col pt-[20px] text-on-surface-variant select-none"
            style={{ gap: `${gapPx}px`, fontSize: `${labelFontPx}px` }}
          >
            {weekdayLabels.map((label, i) => (
              <span key={i} className="flex w-5 items-center justify-end" style={{ height: `${cellPxFinal}px` }}>
                {label}
              </span>
            ))}
          </div>

          <div>
            <div
              className="relative mb-1.5 h-[14px] leading-[14px] text-on-surface-variant select-none"
              style={{ width: `${gridWidth}px`, fontSize: `${labelFontPx}px` }}
            >
              {data.monthLabels.map((m) => (
                <span key={`${m.weekIndex}-${m.label}`} className="absolute top-0 whitespace-nowrap" style={{ left: `${m.weekIndex * colStep}px` }}>
                  {m.label}
                </span>
              ))}
            </div>

            <div className="flex" style={{ gap: `${gapPx}px` }} role="grid" aria-label={tl(lang, 'heatmap.gridAria')}>
              {data.weeks.map((week, wIdx) => (
                <div key={wIdx} className="flex flex-col" style={{ gap: `${gapPx}px` }}>
                  {week.map((cell) => {
                    if (!cell.inRange) {
                      return <span key={cell.date} className="block shrink-0" style={cellStyle} aria-hidden="true" />;
                    }
                    const tip = formatActivityText(cell);
                    if (daily.enabled) {
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          data-heatmap-cell="true"
                          data-date={cell.date}
                          data-level={cell.level}
                          data-daily-click="active"
                          title={`${tip} · ${tl(lang, 'heatmap.clickOpensTitle')}`}
                          aria-label={`${tip} · ${tl(lang, 'heatmap.clickOpensAria')}`}
                          onMouseEnter={() => setInspectCell(cell)}
                          onFocus={() => setInspectCell(cell)}
                          onClick={() => void openDay(cell.date)}
                          style={cellStyle}
                          className="heatmap-cell shrink-0 cursor-pointer hover:ring-2 hover:ring-primary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        />
                      );
                    }
                    return (
                      <div
                        key={cell.date}
                        role="img"
                        data-heatmap-cell="true"
                        data-date={cell.date}
                        data-level={cell.level}
                        data-daily-click="inactive"
                        aria-disabled="true"
                        title={tip}
                        aria-label={tip}
                        onMouseEnter={() => setInspectCell(cell)}
                        onTouchStart={() => setInspectCell(cell)}
                        style={cellStyle}
                        className="heatmap-cell shrink-0 cursor-default"
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-on-surface-variant">
        <span className="min-w-0 break-words">
          {inspectCell
            ? formatActivityText(inspectCell)
            : daily.enabled
              ? tl(lang, 'heatmap.hintClickActive')
              : tl(lang, 'heatmap.hintClickInactive')}
        </span>
        <div className="flex shrink-0 items-center gap-1 text-[11px] text-on-surface-variant" aria-label={tl(lang, 'heatmap.legendAria')}>
          <span>{tl(lang, 'heatmap.less')}</span>
          {([0, 1, 2, 3, 4] as const).map((lvl) => (
            <span key={lvl} className="heatmap-cell inline-block h-[11px] w-[11px]" data-level={lvl} />
          ))}
          <span>{tl(lang, 'heatmap.more')}</span>
        </div>
      </div>
    </>
  );

  if (renderBox) {
    return renderBox({
      badge: activeBadgeText,
      controls,
      body: <div className="px-3.5 py-3">{gridAndLegend}</div>,
    });
  }

  return (
    <section className={embedded ? 'min-w-0 anim-fade-up' : 'card p-4 sm:p-5 anim-fade-up'} aria-label={tl(lang, 'heatmap.regionAria')}>
      <div className={`flex flex-wrap items-center gap-2 ${embedded ? 'mb-3 min-h-10 border-b border-line px-3.5 pb-1' : 'mb-3'}`}>
        <div className="flex min-w-0 flex-1 basis-40 items-baseline gap-2">
          <h2 className={embedded ? 'panel-title truncate' : 'section-label truncate'}>{tl(lang, 'heatmap.title')}</h2>
          <span className="shrink-0 font-mono text-[11px] text-muted">· {activeBadgeText}</span>
        </div>
        <div className="flex items-center gap-1.5">{controls}</div>
      </div>
      {gridAndLegend}
    </section>
  );
}

/** Dedicated `/calendar` page with opt-in gate when the heatmap feature is disabled. */
export function CalendarView() {
  useVault();
  const lang = useLang();
  const locked = useReadOnly();
  const features = vault.features();
  const { heatmap, daily } = features;

  // Calendar view (#72): month, week and agenda, with the activity heatmap below it while that is on
  if (features.calendarView.enabled) {
    return (
      <CalendarPlanner>
        {heatmap.enabled && (
          <section className="space-y-2" aria-labelledby="calendar-activity">
            <h2 id="calendar-activity" className="section-label">
              {tl(lang, 'heatmap.title')}
            </h2>
            <ActivityHeatmap />
          </section>
        )}
      </CalendarPlanner>
    );
  }

  if (!heatmap.enabled) {
    return (
      <PageBody>
        <div className="card max-w-lg space-y-4 p-5 anim-fade-up">
          <div className="flex items-center gap-2 text-lg font-medium">
            <CalendarDays size={20} className="shrink-0 text-ok" />
            {tl(lang, 'heatmap.optInTitle')}
          </div>
          <p className="text-sm text-on-surface-variant">{tl(lang, 'heatmap.optInDesc')}</p>
          <div className="flex flex-wrap gap-2">
            {!locked && (
              <button
                className="btn-primary"
                onClick={() => void vault.updateFeatures({ ...features, heatmap: { enabled: true } })}
              >
                {tl(lang, 'heatmap.enableBtn')}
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

  return (
    <div>
      <PageHeader title={tl(lang, 'heatmap.title')} subtitle={daily.enabled ? tl(lang, 'heatmap.subtitleDailyOn') : tl(lang, 'heatmap.subtitleDailyOff')} />
      <PageBody className="space-y-4">

      <ActivityHeatmap />

      {!daily.enabled && (
        <div className="card flex flex-wrap items-center justify-between gap-3 p-4 text-sm anim-fade-up">
          <span className="min-w-0 flex-1 text-on-surface-variant">{tl(lang, 'heatmap.dailyDisabledNotice')}</span>
          <button className="btn-outlined shrink-0" onClick={() => navigate('/settings')}>
            <Settings size={15} /> {tl(lang, 'heatmap.openSettingsBtn')}
          </button>
        </div>
      )}
      </PageBody>
    </div>
  );
}
