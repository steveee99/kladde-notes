import {
  COCKPIT_ACTION_ICONS, COCKPIT_MAX_NAV_BUTTONS, COCKPIT_NAV_LAYOUTS, COCKPIT_NAV_SIZES,
  COCKPIT_NAV_STYLES, COCKPIT_NAV_TONES, validNavDestination,
  type CockpitLayoutWidget, type CockpitNavButton,
} from '@kladde/shared';
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from '../lib/icons';
import { tl, useLang, type I18nKey } from '../lib/i18n';
import { PlaceholderInput } from './PlaceholderInput';

export function CockpitNavEditor({ widget, suggestions, onChange }: {
  widget: CockpitLayoutWidget;
  suggestions: readonly string[];
  onChange: (patch: Partial<CockpitLayoutWidget>) => void;
}) {
  const lang = useLang();
  const t = (key: string) => tl(lang, `cockpit.nav.${key}` as I18nKey);
  const buttons = widget.buttons ?? [];
  const setButtons = (next: CockpitNavButton[]) => onChange({ buttons: next });
  const full = buttons.length >= COCKPIT_MAX_NAV_BUTTONS;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <label className="text-label-m text-muted">
          {t('layout')}
          <select className="input mt-1" value={widget.layout ?? 'row'} onChange={(e) => onChange({ layout: e.target.value as CockpitLayoutWidget['layout'] })}>
            {COCKPIT_NAV_LAYOUTS.map((value) => <option key={value} value={value}>{t(value)}</option>)}
          </select>
        </label>
        <label className="text-label-m text-muted">
          {t('size')}
          <select className="input mt-1" value={widget.size ?? 'normal'} onChange={(e) => onChange({ size: e.target.value as CockpitLayoutWidget['size'] })}>
            {COCKPIT_NAV_SIZES.map((value) => <option key={value} value={value}>{t(value)}</option>)}
          </select>
        </label>
      </div>
      {buttons.map((button, index) => {
        const edit = (patch: Partial<CockpitNavButton>) => setButtons(buttons.map((b, i) => i === index ? { ...b, ...patch } : b));
        const move = (offset: number) => {
          const next = [...buttons];
          [next[index], next[index + offset]] = [next[index + offset], next[index]];
          setButtons(next);
        };
        return (
          <fieldset key={index} className="min-w-0 space-y-3 rounded-lg border border-line p-3">
            <legend className="px-1 text-label-m text-muted">{t('button')} {index + 1}</legend>
            <div className="flex items-center justify-end gap-1">
              <button type="button" className="btn-icon" disabled={index === 0} title={tl(lang, 'cockpit.moveUp')} aria-label={tl(lang, 'cockpit.moveUp')} onClick={() => move(-1)}><ArrowUp size={17} /></button>
              <button type="button" className="btn-icon" disabled={index + 1 === buttons.length} title={tl(lang, 'cockpit.moveDown')} aria-label={tl(lang, 'cockpit.moveDown')} onClick={() => move(1)}><ArrowDown size={17} /></button>
              <button type="button" className="btn-icon" disabled={full} title={tl(lang, 'cockpit.duplicate')} aria-label={tl(lang, 'cockpit.duplicate')} onClick={() => setButtons([...buttons.slice(0, index + 1), { ...button }, ...buttons.slice(index + 1)])}><Copy size={17} /></button>
              <button type="button" className="btn-icon" title={t('remove')} aria-label={t('remove')} onClick={() => setButtons(buttons.filter((_, i) => i !== index))}><Trash2 size={17} /></button>
            </div>
            {(['label', 'destination', 'tooltip'] as const).map((field) => (
              <label key={field} className="block text-label-m text-muted">
                {t(field)}
                <PlaceholderInput className="input mt-1" aria-label={t(field)} value={button[field] ?? ''} suggestions={suggestions}
                  maxLength={field === 'destination' ? 1200 : field === 'label' ? 120 : 240} required={field !== 'tooltip'}
                  placeholder={field === 'destination' ? 'https://…  /tasks  [[Note]]' : undefined}
                  aria-invalid={field === 'destination' && !!button.destination && !validNavDestination(button.destination)}
                  onValue={(value) => edit({ [field]: value })} />
                {field === 'destination' && <span className="mt-1 block text-caption">{t(button.destination && !validNavDestination(button.destination) ? 'invalid' : 'hint')}</span>}
              </label>
            ))}
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="text-label-m text-muted">
                {t('icon')}
                <select className="input mt-1" value={button.icon ?? ''} onChange={(e) => edit({ icon: COCKPIT_ACTION_ICONS.find((v) => v === e.target.value) })}>
                  <option value="">{t('automatic')}</option>
                  {COCKPIT_ACTION_ICONS.map((value) => <option key={value} value={value}>{tl(lang, `cockpit.actionIcon.${value}` as I18nKey)}</option>)}
                </select>
              </label>
              <label className="text-label-m text-muted">
                {t('color')}
                <select className="input mt-1" value={button.color.startsWith('#') ? 'custom' : button.color} onChange={(e) => edit({ color: e.target.value === 'custom' ? '#536bc2' : e.target.value })}>
                  {COCKPIT_NAV_TONES.map((value) => <option key={value} value={value}>{t(value)}</option>)}
                  <option value="custom">{t('custom')}</option>
                </select>
              </label>
              <label className="text-label-m text-muted">
                {t('style')}
                <select className="input mt-1" value={button.style} onChange={(e) => edit({ style: e.target.value as CockpitNavButton['style'] })}>
                  {COCKPIT_NAV_STYLES.map((value) => <option key={value} value={value}>{t(value)}</option>)}
                </select>
              </label>
            </div>
            {button.color.startsWith('#') && (
              <label className="flex items-center gap-2 text-label-m text-muted">
                <input type="color" value={button.color} onChange={(e) => edit({ color: e.target.value })} />{t('custom')}
              </label>
            )}
            <label className="flex items-center gap-2 text-body-s text-muted">
              <input type="checkbox" checked={button.hideWhenEmpty ?? false} onChange={(e) => edit({ hideWhenEmpty: e.target.checked })} />
              {t('hide')}
            </label>
          </fieldset>
        );
      })}
      <button type="button" className="btn-outlined" disabled={full} onClick={() => setButtons([...buttons, { label: '', destination: '', color: 'accent', style: 'tonal' }])}>
        <Plus size={16} />{t('add')}
      </button>
    </div>
  );
}
