import type { SpaceMode } from '@kladde/shared';
import { tl, useLang } from '../lib/i18n';

/** Segmented control for per-space sync mode (`null` = server default, `'offline'`, `'online'`) */
export function SpaceModeControl({
  value,
  defaultOnline,
  disabled,
  busy,
  error,
  onChange,
  testId,
}: {
  value: SpaceMode | null;
  defaultOnline: boolean;
  disabled?: boolean;
  busy?: boolean;
  error?: string;
  onChange: (mode: SpaceMode | null) => void;
  testId?: string;
}) {
  const lang = useLang();
  const options: { value: SpaceMode | null; key: string; label: string }[] = [
    {
      value: null,
      key: 'default',
      label: tl(lang, 'settings.spaceModeDefault', { mode: tl(lang, defaultOnline ? 'settings.spaceModeOnline' : 'settings.spaceModeOffline') }),
    },
    { value: 'offline', key: 'offline', label: tl(lang, 'settings.spaceModeOffline') },
    { value: 'online', key: 'online', label: tl(lang, 'settings.spaceModeOnline') },
  ];
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end" {...(testId ? { [testId]: '' } : {})}>
      <div className="segmented h-auto max-w-full flex-wrap" role="group" aria-label={tl(lang, 'settings.spaceModeTitle')}>
        {options.map((o) => {
          const active = value === o.value;
          return (
            <button
              key={o.key}
              type="button"
              aria-pressed={active}
              data-space-mode={o.key}
              disabled={disabled}
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!active && !disabled && !busy) onChange(o.value);
              }}
              className={`h-auto min-h-8 whitespace-normal py-1 disabled:opacity-50 ${busy ? 'opacity-50' : ''}`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {busy && <span className="text-caption text-muted" role="status">{tl(lang, 'settings.spaceModeSwitching')}</span>}
      {error && <span className="text-caption text-red" role="alert">{error}</span>}
    </div>
  );
}
