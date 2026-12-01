import { useId, useRef, useState } from 'react';
import { CalendarDays, CalendarRange, FilePlus2, LayoutTemplate, Maximize2, Minimize2, Pencil, Trash2 } from '../lib/icons';
import { Editor } from '../editor/Editor';
import { editorHost } from '../editor/host';
import type { TemplateToken } from '../editor/variables';
import { customTypeOf, findNoteType, setCustomType, INBOX_FOLDER, noteLocationValue, parseNoteLocation, PERIODIC_PLACEHOLDERS, Template, TEMPLATE_PLACEHOLDERS, variablePlaceholder, type PeriodKind } from '@kladde/shared';
import { useVariables } from '../data/variables';
import { useVault, vault } from '../data/vault';
import { folderDisplayName, tl, useLang, type I18nKey } from '../lib/i18n';
import { useReadOnly } from '../lib/readOnly';
import { Dropdown } from './Dropdown';
import { SettingsPage } from './SettingsPage';

const newId = () => `tpl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Own templates for new notes (projects, meetings …); stored in the synced settings, none at first */
export function TemplatesView() {
  useVault();
  const lang = useLang();
  const readOnly = useReadOnly();
  const templates = vault.templates();
  const [editing, setEditing] = useState<Template | null>(null);
  const [editingDaily, setEditingDaily] = useState(false);
  const [editingPeriod, setEditingPeriod] = useState<PeriodKind | null>(null);
  const { daily, weekly, monthly } = vault.features();
  const periods = ([['week', weekly.enabled], ['month', monthly.enabled]] as const).filter(([, on]) => on).map(([k]) => k);

  return (
    <SettingsPage title={tl(lang, 'templates.title')}>
      <p className="text-body-m text-muted">{tl(lang, 'templates.intro')}</p>

      {editingDaily ? (
        <TemplateEditor
          daily
          template={{ id: 'daily', label: tl(lang, 'templates.dailyLabel'), folder: daily.folder, content: vault.dailyTemplate() }}
          isNew={false}
          onDone={() => setEditingDaily(false)}
        />
      ) : editingPeriod ? (
        <TemplateEditor
          period={editingPeriod}
          template={{ id: editingPeriod, label: tl(lang, editingPeriod === 'week' ? 'templates.weeklyLabel' : 'templates.monthlyLabel'), folder: '', content: vault.periodicTemplate(editingPeriod) }}
          isNew={false}
          onDone={() => setEditingPeriod(null)}
        />
      ) : editing ? (
        <TemplateEditor key={editing.id} template={editing} isNew={!templates.some((t) => t.id === editing.id)} onDone={() => setEditing(null)} />
      ) : (
        <>
          {daily.enabled && (
            <section className="card anim-fade-up">
              <div className="flex items-center gap-3 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
                  <CalendarDays size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{tl(lang, 'templates.dailyLabel')}</div>
                  <div className="truncate text-xs text-on-surface-variant">{tl(lang, 'templates.dailyHint')}</div>
                </div>
                <button className="btn-icon h-8 w-8 shrink-0" disabled={readOnly} title={tl(lang, 'common.edit')} onClick={() => setEditingDaily(true)}>
                  <Pencil size={15} />
                </button>
              </div>
            </section>
          )}
          {periods.map((kind) => (
            <section key={kind} className="card anim-fade-up" data-template-period={kind}>
              <div className="flex items-center gap-3 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
                  {kind === 'week' ? <CalendarRange size={18} /> : <CalendarDays size={18} />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{tl(lang, kind === 'week' ? 'templates.weeklyLabel' : 'templates.monthlyLabel')}</div>
                  <div className="truncate text-xs text-on-surface-variant">{tl(lang, 'templates.periodicHint')}</div>
                </div>
                <button
                  className="btn-icon h-8 w-8 shrink-0"
                  disabled={readOnly}
                  title={tl(lang, 'common.edit')}
                  aria-label={`${tl(lang, 'common.edit')}: ${tl(lang, kind === 'week' ? 'templates.weeklyLabel' : 'templates.monthlyLabel')}`}
                  onClick={() => setEditingPeriod(kind)}
                >
                  <Pencil size={15} />
                </button>
              </div>
            </section>
          ))}
          <section className="card divide-y divide-outline-variant anim-fade-up">
            {!templates.length && (
              <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-on-surface-variant">
                <LayoutTemplate size={28} className="text-on-surface-variant" />
                {tl(lang, 'templates.empty')}
              </div>
            )}
            {templates.map((t) => (
              <div key={t.id} className="flex items-center gap-3 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
                  <LayoutTemplate size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{t.label}</div>
                  <div className="truncate text-xs text-on-surface-variant">
                    {t.group && vault.group(t.group) ? `${vault.group(t.group)!.name}${t.folder ? ` / ${t.folder}` : ''}` : folderDisplayName(t.folder, lang)}
                  </div>
                </div>
                <button className="btn-icon h-8 w-8 shrink-0" disabled={readOnly} title={tl(lang, 'common.edit')} onClick={() => setEditing(t)}>
                  <Pencil size={15} />
                </button>
                <button
                  className="btn-icon h-8 w-8 shrink-0"
                  disabled={readOnly}
                  title={tl(lang, 'common.delete')}
                  onClick={() => confirm(tl(lang, 'templates.deleteConfirm', { label: t.label })) && void vault.removeTemplate(t.id)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </section>
          <button
            className="btn-primary px-5 anim-fade-up"
            disabled={readOnly}
            onClick={() =>
              setEditing({
                id: newId(),
                label: '',
                folder: INBOX_FOLDER,
                content: '# {{title}}\n\n',
              })
            }
          >
            <FilePlus2 size={16} /> {tl(lang, 'templates.newBtn')}
          </button>
        </>
      )}
    </SettingsPage>
  );
}

/** Edits an own template; with `daily` the fixed daily note template (no name or folder, those come from the daily note settings) */
function TemplateEditor({ template, isNew, daily: dailyOnly, period, onDone }: { template: Template; isNew: boolean; daily?: boolean; period?: PeriodKind; onDone: () => void }) {
  /** Daily, weekly and monthly templates have no name or folder: their settings decide those */
  const daily = dailyOnly || !!period;
  const lang = useLang();
  const [label, setLabel] = useState(template.label);
  const [folder, setFolder] = useState(template.folder);
  /** The group new notes from this template belong to (none: the own space) */
  const [group, setGroup] = useState(template.group && vault.group(template.group) ? template.group : undefined);
  const [content, setContentState] = useState(template.content);
  /** The text as typed: the editor reports it with a short delay, saving flushes it first */
  const contentRef = useRef(template.content);
  const setContent = (next: string | ((c: string) => string)) => {
    const value = typeof next === 'function' ? next(contentRef.current) : next;
    contentRef.current = value;
    setContentState(value);
  };
  const [large, setLarge] = useState(false);
  const editorId = useId();
  const folders = [...new Set([...(group ? [] : [folder]), ...vault.folders(), ''])];
  /** Groups the user may write in: their folders are destinations too */
  const groups = vault.groups.filter((g) => g.role === 'owner' || g.role === 'editor');
  const locations = [
    ...folders.map((f) => ({ value: noteLocationValue({ folder: f }), label: folderDisplayName(f, lang) })),
    ...groups.flatMap((g) =>
      [...new Set(['', ...(group === g.id ? [folder] : []), ...vault.groupFolders(g.id)])].map((f) => ({ value: noteLocationValue({ group: g.id, folder: f }), label: `${g.name}${f ? ` / ${f}` : ''}` }))
    ),
  ];
  // Variables of the folder the notes go to; the placeholder stays in the new note, so it follows the variable
  const scope = useVariables({ space: group ? `group:${group}` : 'own', folder: period ? (period === 'week' ? vault.features().weekly.folder : vault.features().monthly.folder) : folder });
  const variables = scope.list();

  // The custom note type of the new notes is part of the template's text (`type: custom:<name>`)
  const types = vault.noteTypes(group ? `group:${group}` : 'own');
  const typeName = customTypeOf(content);
  const typeValue = typeName === null ? '' : (findNoteType(types, typeName)?.name ?? typeName);

  const placeholderLabel = (token: string, fallback: string) => {
    if (token === '{{title}}') return tl(lang, daily ? 'templates.placeholder.dailyTitle' : 'templates.placeholder.title');
    if (token === '{{date}}') return tl(lang, daily ? 'templates.placeholder.dailyDate' : 'templates.placeholder.date');
    if (token === '{{zid}}') return tl(lang, 'templates.placeholder.zid');
    return fallback;
  };

  /** What `{{` offers besides the variables */
  const tokens: TemplateToken[] = period
    ? PERIODIC_PLACEHOLDERS.filter((p) => p.kinds.includes(period)).map((p) => ({ token: p.token, label: tl(lang, `templates.periodic.${p.token.slice(2, -2)}` as I18nKey) }))
    : TEMPLATE_PLACEHOLDERS.filter((p) => !daily || p.token !== '{{zid}}').map((p) => ({ token: p.token, label: placeholderLabel(p.token, p.label) }));

  const save = async () => {
    editorHost.flush();
    const content = contentRef.current;
    if (period) {
      await vault.savePeriodicTemplate(period, content);
      onDone();
      return;
    }
    if (daily) {
      await vault.saveDailyTemplate(content);
      onDone();
      return;
    }
    await vault.saveTemplate({
      id: template.id,
      label: label.trim(),
      folder,
      ...(group ? { group } : {}),
      content,
    });
    onDone();
  };

  return (
    <form
      className="card space-y-3 p-5 anim-fade-up"
      onSubmit={(e) => {
        e.preventDefault();
        if (daily || label.trim()) void save();
      }}
    >
      <h2 className="text-title-m text-strong">{period ? template.label : daily ? tl(lang, 'templates.dailyLabel') : isNew ? tl(lang, 'templates.createTitle') : tl(lang, 'templates.editTitle')}</h2>
      {daily ? (
        <p className="text-sm text-on-surface-variant">{tl(lang, period ? 'templates.periodicHint' : 'templates.dailyHint')}</p>
      ) : (
        <>
          <input autoFocus={isNew} className="input" placeholder={tl(lang, 'templates.namePlaceholder')} value={label} onChange={(e) => setLabel(e.target.value)} />
          <div className="flex flex-col gap-1.5 text-sm text-on-surface-variant sm:flex-row sm:items-center sm:gap-2">
            <span className="shrink-0">{tl(lang, 'templates.folderLabel')}</span>
            <Dropdown
              value={noteLocationValue({ group, folder })}
              onChange={(v) => {
                const loc = parseNoteLocation(v);
                setGroup(loc.group);
                setFolder(loc.folder);
              }}
              aria-label={tl(lang, 'templates.folderLabel')}
              className="sm:w-auto sm:min-w-[14rem]"
              options={locations}
            />
          </div>
        </>
      )}
      {(types.length > 0 || typeValue) && (
        <div className="flex flex-col gap-1.5 text-sm text-on-surface-variant sm:flex-row sm:items-center sm:gap-2">
          <span className="shrink-0">{tl(lang, 'types.label')}</span>
          <Dropdown
            value={typeValue}
            onChange={(v) => setContent((c) => setCustomType(c, v || null))}
            aria-label={tl(lang, 'types.label')}
            className="sm:w-auto sm:min-w-[14rem]"
            options={[{ value: '', label: tl(lang, 'types.none') }, ...[...new Set([...types.map((x) => x.name), ...(typeValue ? [typeValue] : [])])].map((v) => ({ value: v, label: v }))]}
          />
        </div>
      )}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span id={`${editorId}-label`} className="text-body-s font-medium text-text">
            {tl(lang, 'templates.editorLabel')}
          </span>
          <button type="button" className="btn-text ml-auto !h-7 px-2 text-caption" aria-pressed={large} onClick={() => setLarge((v) => !v)}>
            {large ? <Minimize2 size={14} /> : <Maximize2 size={14} />} {tl(lang, large ? 'templates.collapse' : 'templates.expand')}
          </button>
        </div>
        <div
          className={`template-editor overflow-auto rounded-md border border-line bg-bg px-3 py-2 focus-within:border-acc-line ${large ? 'h-[75vh]' : 'h-[min(60vh,36rem)] min-h-[20rem]'}`}
          role="group"
          aria-labelledby={`${editorId}-label`}
          data-template-editor
        >
          <Editor
            docKey={`template:${template.id}`}
            value={content}
            source
            autoFocus={!isNew}
            variables={scope}
            templateTokens={tokens}
            placeholder={tl(lang, daily ? 'templates.dailyContentPlaceholder' : 'templates.contentPlaceholder')}
            onChange={(v) => {
              contentRef.current = v;
              setContent(v);
            }}
          />
        </div>
        <p className="text-caption text-muted">{tl(lang, 'templates.editorHint')}</p>
      </div>
      {period ? (
        <div className="text-xs text-on-surface-variant">
          {tl(lang, 'templates.placeholdersLabel')}{' '}
          {PERIODIC_PLACEHOLDERS.filter((p) => p.kinds.includes(period)).map((p, i) => (
            <span key={p.token}>
              {i > 0 && ' · '}
              <button type="button" className="font-mono text-on-surface-variant hover:text-primary" title={tl(lang, 'templates.insertEndTitle')} onClick={() => setContent((c) => c + p.token)}>
                {p.token}
              </button>{' '}
              {tl(lang, `templates.periodic.${p.token.slice(2, -2)}` as I18nKey)}
            </span>
          ))}
        </div>
      ) : (
      <div className="text-xs text-on-surface-variant">
        {tl(lang, 'templates.placeholdersLabel')}{' '}
        {TEMPLATE_PLACEHOLDERS.filter((p) => !daily || p.token !== '{{zid}}').map((p, i) => (
          <span key={p.token}>
            {i > 0 && ' · '}
            <button type="button" className="font-mono text-on-surface-variant hover:text-primary" title={tl(lang, 'templates.insertEndTitle')} onClick={() => setContent((c) => c + p.token)}>
              {p.token}
            </button>{' '}
            {placeholderLabel(p.token, p.label)}
          </span>
        ))}
      </div>
      )}
      {variables.length > 0 && (
        <div className="text-xs text-on-surface-variant" data-template-variables>
          {tl(lang, 'vars.templateLabel')}{' '}
          {variables.map((e, i) => (
            <span key={e.name}>
              {i > 0 && ' · '}
              <button type="button" className="font-mono text-on-surface-variant hover:text-primary" title={tl(lang, 'templates.insertEndTitle')} onClick={() => setContent((c) => c + variablePlaceholder(e.name))}>
                {variablePlaceholder(e.name)}
              </button>{' '}
              {scope.resolve(e.name).text}
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <button className="btn-primary px-5" disabled={!daily && !label.trim()}>
          {tl(lang, 'common.save')}
        </button>
        <button type="button" className="btn-ghost px-4" onClick={onDone}>
          {tl(lang, 'common.cancel')}
        </button>
      </div>
    </form>
  );
}
