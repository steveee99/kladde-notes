import { lazy } from 'react';
import { defineClientPlugin } from '@kladde/plugin-api/client';
import { LogbookIcon } from './icon.js';
import { LogbookSettings } from './Settings.js';

// Pages load on first use, like Kladde's own pages
const LogbookPage = lazy(() => import('./LogbookPage.js').then((m) => ({ default: m.LogbookPage })));
const LogbookInspector = lazy(() => import('./LogbookInspector.js').then((m) => ({ default: m.LogbookInspector })));
const LogbookHome = lazy(() => import('./LogbookHome.js').then((m) => ({ default: m.LogbookHome })));
const GaugeView = lazy(() => import('./GaugeView.js').then((m) => ({ default: m.GaugeView })));
const LogbookBlock = lazy(() => import('./LogbookBlock.js').then((m) => ({ default: m.LogbookBlock })));

/**
 * Client part of the example plugin: a page with a navigation entry, a command, a block for notes, an inspector tab,
 * a settings tab, a box on the home screen and a cockpit view (the gauge)
 */
export default defineClientPlugin({
  id: 'logbook',
  name: { de: 'Logbuch', en: 'Logbook' },
  summary: { de: 'Kurze Einträge mit Stimmung, verschlüsselt gespeichert', en: 'Short entries with a mood, stored encrypted' },
  description: {
    de: 'Ein Beispiel-Plugin: eigene Tabellen mit Migrationen, verschlüsselte Einträge, ein Menüpunkt und Einträge, die auf Wunsch zu Notizen werden.',
    en: 'An example plugin: own tables with migrations, encrypted entries, a navigation entry and entries that become notes on request.',
  },
  icon: LogbookIcon,
  pages: [
    { path: '', component: LogbookPage },
    { path: '/new', component: LogbookPage },
  ],
  nav: [{ label: { de: 'Logbuch', en: 'Logbook' }, bottomBar: true }],
  commands: [{ id: 'new', label: { de: 'Neuer Logbuch-Eintrag', en: 'New logbook entry' }, keywords: 'journal tagebuch', path: '/new' }],
  // ```logbook in a note shows the latest entries; /logbook in the editor inserts one
  blocks: [{ lang: 'logbook', label: { de: 'Logbuch-Einträge', en: 'Logbook entries' }, keywords: 'journal tagebuch', template: 'limit: 5', height: 220, component: LogbookBlock }],
  // A tab in the inspector next to logbook notes (plugin API 1.3)
  inspector: [{ id: 'entry', label: { de: 'Logbuch', en: 'Logbook' }, types: ['plugin:logbook:entry'], component: LogbookInspector }],
  // A box on the home screen (plugin API 1.6); it needs the cockpit data of its own source
  home: [{ id: 'today', label: { de: 'Logbuch', en: 'Logbook' }, weight: 1, wide: true, href: '/p/logbook', component: LogbookHome }],
  quickLinks: [{ id: 'logbook', label: { de: 'Logbuch', en: 'Logbook' }, href: '/p/logbook', icon: 'FileText' }],
  // Own view for cockpit widgets (plugin API 1.6): a gauge over a text or state field
  cockpitViews: [
    {
      name: 'gauge',
      label: { de: 'Anzeige', en: 'Gauge' },
      needs: { groupBy: ['state', 'text'] },
      options: [{ key: 'value', type: 'text', label: { de: 'Zielwert', en: 'Target value' }, default: 'good' }],
      tv: true,
      component: GaugeView,
    },
  ],
  settings: LogbookSettings,
});
