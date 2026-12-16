import { useRef, useState } from 'react';
import { Archive, ArchiveRestore, Briefcase, ChevronDown, Hash, Library, Lightbulb, Target, Unlink } from '../lib/icons';
import { ContextMenu, type MenuAction, type MenuAnchor } from './ContextMenu';
import { DEFAULT_PARA_FOLDERS, PROJECT_STATUSES, ZETTEL_TYPES, extractMeta, isProjectNote, restoreTarget, roleOfPath, splitPath } from '@kladde/shared';
import { useVault, vault } from '../data/vault';
import type { LocalNote } from '../data/db';
import { ChipSelect } from './ChipSelect';
import { folderDisplayName, folderLeafDisplayName, projectStatusLabel, t, useLang, zettelTypeLabel } from '../lib/i18n';

const STATUS_TONE: Record<string, string> = { aktiv: 'text-ok', pausiert: 'text-warn', fertig: 'text-on-surface-variant' };

/** Context actions by PARA role inside an open note: inbox quick-file, project status, archive/restore, Zettel type */
export function ParaBar({ note, isOrphan }: { note: LocalNote; isOrphan?: boolean }) {
  useVault();
  const lang = useLang();
  if (note.access !== 'owner') return null;
  const features = vault.features();
  const roleConfig = vault.roleConfig();
  const role = roleOfPath(note.path, roleConfig);
  const meta = extractMeta(note.path, note.content);
  const folder = splitPath(note.path).folder;
  const archiveRoot = features.para.folders.archive;
  const restoreDest = features.para.enabled ? restoreTarget(folder, archiveRoot) : null;
  const archived = restoreDest !== null;
  const isProject = features.para.enabled && isProjectNote(note.path, roleConfig);

  const showInboxActions = role === 'inbox' && (features.para.enabled || features.zettel.enabled);
  const showProjectControls = isProject;
  const showZettelControls = role === 'zettel' && features.zettel.enabled;
  const showRestoreBtn = archived;
  const showArchiveBtn = !archived && features.para.enabled && role !== 'inbox' && !isProject && role !== 'archive' && folder !== archiveRoot;

  if (!showInboxActions && !showProjectControls && !showZettelControls && !showRestoreBtn && !showArchiveBtn) return null;

  const shortLabel = (f: string) => folderLeafDisplayName(f, lang).replace(/^\d+\s+/, '') || folderLeafDisplayName(f, lang);
  const projectsLabel = features.para.folders.projects === DEFAULT_PARA_FOLDERS.projects ? t('para.projectBadge') : shortLabel(features.para.folders.projects);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm anim-fade-in">
      {showInboxActions && <SortInMenu note={note} projectsLabel={projectsLabel} shortLabel={shortLabel} />}

      {showProjectControls && (
        <>
          <span className="chip">{t('para.projectBadge')}</span>
          <ChipSelect
            className={STATUS_TONE[meta.frontmatter.status ?? 'aktiv'] ?? ''}
            value={meta.frontmatter.status ?? 'aktiv'}
            aria-label={t('para.projectStatusLabel')}
            onChange={(val) => void vault.setFrontmatter(note.id, { status: val })}
          >
            {PROJECT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {projectStatusLabel(s, lang)}
              </option>
            ))}
          </ChipSelect>
          {meta.frontmatter.frist && <span className="chip">{t('para.deadlineBadge', { date: meta.frontmatter.frist })}</span>}
        </>
      )}

      {showZettelControls && (
        <>
          <span className="chip">
            <Lightbulb size={12} /> {t('para.zettelBtn')}
          </span>
          {meta.frontmatter.id && (
            <span className="chip font-mono" title={t('para.zettelIdTitle')}>
              <Hash size={11} />
              {meta.frontmatter.id}
            </span>
          )}
          <ChipSelect
            value={meta.frontmatter.typ ?? ''}
            aria-label={t('para.zettelTypeLabel')}
            onChange={(val) => void vault.setFrontmatter(note.id, { typ: val || null })}
          >
            <option value="">{t('para.typePlaceholder')}</option>
            {ZETTEL_TYPES.map((zt) => (
              <option key={zt.id} value={zt.id}>
                {zettelTypeLabel(zt.id, lang).label}
              </option>
            ))}
          </ChipSelect>
          {(isOrphan ?? (!vault.online && vault.links().isOrphan(note.id))) && (
            <span className="chip text-warn" title={t('para.zettelOrphanTitle')}>
              <Unlink size={12} /> {t('para.zettelOrphanBadge')}
            </span>
          )}
        </>
      )}

      {showRestoreBtn ? (
        <button className="btn-ghost ml-auto py-1" onClick={() => void vault.restoreNote(note.id)}>
          <ArchiveRestore size={15} /> {t('para.restoreToBtn', { folder: restoreDest ? folderDisplayName(restoreDest, lang) : t('common.topLevelPlain') })}
        </button>
      ) : (
        showArchiveBtn && (
          <button className="btn-ghost ml-auto py-1 text-on-surface-variant" onClick={() => void vault.archiveNote(note.id)} title={t('para.finishTitle')}>
            <Archive size={15} /> {t('para.archiveBtn')}
          </button>
        )
      )}
    </div>
  );
}

/**
 * "Sort in" for an inbox note: one quiet button that opens the destinations (projects, areas, resources, Zettel,
 * archive) as a menu, instead of a row of five equally loud buttons.
 */
function SortInMenu({ note, projectsLabel, shortLabel }: { note: LocalNote; projectsLabel: string; shortLabel: (folder: string) => string }) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const features = vault.features();
  const folders = features.para.folders;
  const actions: MenuAction[] = [
    ...(features.para.enabled
      ? [
          { icon: Briefcase, label: projectsLabel, onSelect: () => void vault.moveNote(note.id, folders.projects) },
          { icon: Target, label: shortLabel(folders.areas), onSelect: () => void vault.moveNote(note.id, folders.areas) },
          { icon: Library, label: shortLabel(folders.resources), onSelect: () => void vault.moveNote(note.id, folders.resources) },
        ]
      : []),
    ...(features.zettel.enabled ? [{ icon: Lightbulb, label: t('para.zettelBtn'), onSelect: () => void vault.toZettel(note.id) }] : []),
    ...(features.para.enabled ? [{ icon: Archive, label: t('para.archiveBtn'), onSelect: () => void vault.archiveNote(note.id) }] : []),
  ];
  return (
    <span className="edit-only">
      <button
        ref={button}
        type="button"
        className="btn-outlined !h-7 !gap-1.5 !px-2.5 text-label-m"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => {
          // Opens below the button, aligned to its left edge (the note's column)
          const r = e.currentTarget.getBoundingClientRect();
          setAnchor(anchor ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        <span aria-hidden className="para-dot !mx-0" data-role="inbox" />
        {t('para.sortLabel')}
        <ChevronDown size={14} className={`transition-transform duration-150 ${anchor ? 'rotate-180' : ''}`} />
      </button>
      {anchor && <ContextMenu anchor={anchor} actions={actions} label={t('para.sortLabel')} onClose={() => setAnchor(null)} returnFocus={button.current} />}
    </span>
  );
}
