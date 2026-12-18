import type { CockpitActionIcon } from '@kladde/shared';
import { Activity, Bookmark, BugReport, CheckCircle2, Clock, Code, Dashboard, Database, ExternalLink, FileText, GitBranch, Globe, Merge, SlidersHorizontal, Star, SwapHoriz, Ticket, Users, Zap } from '../lib/icons';

export const ACTION_ICONS: Record<CockpitActionIcon, typeof ExternalLink> = {
  compare: SwapHoriz,
  mr: Merge,
  branch: GitBranch,
  jobs: BugReport,
  project: GitBranch,
  group: Users,
  jira: Ticket,
  link: ExternalLink,
  globe: Globe,
  activity: Activity,
  code: Code,
  doc: FileText,
  zap: Zap,
  clock: Clock,
  settings: SlidersHorizontal,
  dashboard: Dashboard,
  database: Database,
  check: CheckCircle2,
  star: Star,
  bookmark: Bookmark,
};

