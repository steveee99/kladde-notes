import type { Localized } from './index.js';

// Shared by `/server` (sources) and `/client` (views, `useCockpitSource`); no node or express types here

export type PluginCockpitFieldType = 'text' | 'key' | 'number' | 'date' | 'duration' | 'person' | 'state' | 'labels' | 'bool';
export type PluginCockpitParamType = 'text' | 'enum' | 'bool' | 'number' | 'list';
export type PluginCockpitValue = string | number | boolean | null | string[];
export type PluginCockpitParamValue = string | number | boolean | string[];

export interface PluginCockpitField {
  key: string;
  label: Localized;
  type: PluginCockpitFieldType;
}

export interface PluginCockpitParam {
  key: string;
  label: Localized;
  type: PluginCockpitParamType;
  options?: { value: string; label: Localized }[];
  default?: PluginCockpitParamValue;
  placeholder?: string;
  hint?: Localized;
  min?: number;
  max?: number;
}

export interface PluginCockpitRow {
  id: string;
  url?: string;
  /** Optional per-field URLs rendered as links in cockpit tables and lists */
  links?: Record<string, string>;
  values: Record<string, PluginCockpitValue>;
}
