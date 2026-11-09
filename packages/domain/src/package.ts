import type { Manifest } from './manifest';

/** Stable download envelope for declarative Agent configuration packages. */
export const AGENT_PACKAGE_VERSION = 'agenthub.package.v1' as const;

export interface AgentPackageEnvironmentVariable {
  name: string;
  required: boolean;
  secret: boolean;
  description?: string;
}

export interface AgentPackage {
  package_version: typeof AGENT_PACKAGE_VERSION;
  agent: {
    id: string;
    slug: string;
    title: string;
    version: string;
    creator: string | null;
  };
  manifest: Manifest;
  integrity: {
    manifest_sha256: string;
  };
  installation: {
    mode: 'hosted' | 'desktop_pending';
    required_environment: AgentPackageEnvironmentVariable[];
    manual_steps: string[];
  };
}
