export type AtlassianKind = 'cloud' | 'datacenter';

/** An Atlassian site (Cloud) or Jira/Confluence instance pair (Data Center) configured by an admin */
export interface AtlassianInstanceInfo {
  id: string;
  name: string;
  kind: AtlassianKind;
  /** Jira base URL (empty when Data Center only configures Confluence) */
  jiraUrl: string;
  /** Confluence base URL (for Cloud automatically `<jiraUrl>/wiki`; empty when Data Center only configures Jira) */
  confluenceUrl: string;
}

export interface AdminAtlassianInstance extends AtlassianInstanceInfo {
  fromEnv: boolean;
  overridden?: boolean;
}

export interface GitlabCredentialInfo {
  instanceId: string;
  url: string;
  username: string;
  name: string;
  updatedAt: number;
}

export interface AtlassianCredentialInfo {
  /** Present when connected through an admin-configured Atlassian server */
  instanceId?: string;
  instanceName?: string;
  kind: AtlassianKind;
  jiraUrl: string;
  confluenceUrl: string;
  email: string;
  jiraAccountName: string | null;
  confluenceAccountName: string | null;
  hasSeparateConfluenceToken: boolean;
  updatedAt: number;
}

export interface SimulatorCredentialsInfo {
  gitlabInstanceId: string;
  gitlabUrl: string;
  gitlabToken: string;
  jiraUrl: string;
  jiraKind: 'cloud' | 'datacenter';
  jiraEmail: string;
  jiraToken: string;
  jenkinsUrl: string;
  jenkinsUser: string;
  jenkinsToken: string;
}

export interface JenkinsCredentialInfo {
  id: string;
  name: string;
  url: string;
  username: string;
  displayName: string;
  updatedAt: number;
}

/** Central view of a user's external credentials (GitLab + unified Atlassian + Jenkins) */
export interface UserCredentials {
  gitlab: GitlabCredentialInfo | null;
  atlassian: AtlassianCredentialInfo | null;
  jenkins?: JenkinsCredentialInfo | null;
  jenkinsInstances?: JenkinsCredentialInfo[];
  gitlabInstances: { id: string; url: string }[];
  atlassianInstances: AtlassianInstanceInfo[];
  jenkinsDefaultUrl?: string;
  simulator?: SimulatorCredentialsInfo;
}
