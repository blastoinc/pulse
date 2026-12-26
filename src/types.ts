import { maybe, num, oneOf, recordOf, str } from "./blasto-runtime.ts";
import type { Language } from "./i18n/languages.ts";

export interface Config {
  ADMIN_PUBLIC_URL?: string;
  COMMAND_CENTER_URL?: string;
  PULSE_URL?: string;
  BOTS_URL?: string;
  verifiedManifest?: () => import("./licensing.ts").Manifest | undefined;
  ADMIN_API_URL?: string;
  BLASTO_ADMIN_URL?: string;
  /** @deprecated Use ADMIN_API_URL for license status checks. */
  ADMIN_URL?: string;
  ADMIN_API_TOKEN?: string;
  BLASTO_INVITE_SERVICE_SECRET?: string;
  BLASTO_INVITE_CODES?: string;
  CORE_URL?: string;
  CORE_API_TOKEN?: string;
  /** Turns on shared sign-in with Blasto Core. */
  CORE_SSO_URL?: string;
  CORE_SSO_CLIENT_ID?: string;
  CORE_SSO_CLIENT_SECRET?: string;
  /** Optional Core-issued sync credential, only for the configured SSO origin. */
  CORE_CONTEXT_SERVICE_TOKEN?: string;
  /** Optional service binding for server requests to CORE_SSO_URL. */
  CORE?: Fetcher;
  VIBE_URL?: string;
  VIBE_API_TOKEN?: string;
  BLASTO_LOCAL_MODE?: string;
  /** Public Turnstile site key. Leave unset with TURNSTILE_SECRET_KEY to disable bot checks. */
  TURNSTILE_SITE_KEY?: string;
  /** Turnstile secret. Store as a Worker secret or server environment value. */
  TURNSTILE_SECRET_KEY?: string;
  /** Set to "true" to fail closed even when the Turnstile keys are missing. */
  TURNSTILE_REQUIRED?: string;
  STORAGE_BACKEND?: string;
  licenseStatus?: () => LicenseStatus;
  beforeResearchCommit?: (request: Request) => Promise<Response | undefined>;
  MAIL?: (from: string, to: string, raw: string) => Promise<void>;
  objects?: import("./adapters/object-storage.ts").Objects;
  EMAIL_FROM?: string;
}
export interface Env extends Config {
  PULSE: DurableObjectNamespace;
  EMAIL?: SendEmail;
  ADMIN?: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  BLASTO_LICENSE_KEY?: string;
  LICENSE_TENANT_ID?: string;
  LICENSE_ED25519_PUBLIC_KEY?: string;
  LICENSE_OFFLINE_GRACE_HOURS?: string;
  R2_BUCKET?: R2Bucket;
  DB?: D1Database;
  HYPERDRIVE?: Hyperdrive;
}
export interface ExternalSources {
  hacker_news: boolean;
  reddit: boolean;
  github: boolean;
  app_store: boolean;
}
export interface Settings {
  core_url: string;
  vibe_url: string;
  email_notifications: boolean;
  external_sources_enabled: boolean;
  external_sources: ExternalSources;
}
export interface PublicCitation {
  source: "hacker_news" | "reddit" | "github" | "app_store";
  title: string;
  snippet: string;
  author: string;
  timestamp: string;
  url: string;
  score: number | null;
}
export interface FeedNote {
  source: PublicCitation["source"];
  kind: "timeout" | "limited" | "tooLarge" | "failed" | "empty";
  text: string;
}
export interface Workspace {
  id: string;
  owner_id: string;
  created_at: number;
}
export interface User {
  preferred_language?: Language;
  id: string;
  email: string;
  name?: string;
  workspace_id: string;
  role: "owner" | "member" | "viewer";
  salt: string;
  hash: string;
  revision: number;
  core_sub?: string;
}
/** Check an account from the rules before it is stored. */
export const account = recordOf({
  id: str, email: str, workspace_id: str, role: oneOf("owner", "member", "viewer"), salt: str, hash: str, revision: num,
  preferred_language: maybe(oneOf("en", "es")), core_sub: maybe(str), name: maybe(str),
});
export interface Session {
  email: string;
  expires: number;
  revision: number;
  core_sid?: string;
  checked_at?: number;
  permissions?: string[];
  product_scopes?: string[];
  tenant_id?: string;
  app_role?: string;
}
export interface EmailNotice {
  to: string;
  subject: string;
  text: string;
}
export interface ScoreBreakdown {
  pain_severity: number;
  frequency: number;
  willingness_to_pay: number;
  market_gap: number;
  build_feasibility: number;
  pulse_score: number;
}
export interface StressTest {
  failure_modes: string[];
  distribution_hurdles: string[];
  why_unsolved: string;
  validation_experiments: string[];
  verdict: string;
  citations?: PublicCitation[];
}
export interface ClarifyingPrompt {
  id: string;
  label: string;
  type: "dropdown" | "checkboxes";
  options: string[];
  defaults: string[];
  custom_notes: string;
}
export interface Decisions {
  selections: Record<string, string[]>;
  notes: Record<string, string>;
}
export interface ResearchInput extends Decisions {
  industry: string;
  persona: string;
  workflow: string;
  lenses: string[];
  model: string;
}
export interface ResearchRun extends ResearchInput {
  id: string;
  workspace_id: string;
  created_at: number;
  source: "offline" | "core";
  opportunity_ids: string[];
  prompts: ClarifyingPrompt[];
  stress_tests?: Record<string, StressTest>;
  citations?: PublicCitation[];
  feed_notes?: FeedNote[];
}
export interface Opportunity {
  id: string;
  workspace_id: string;
  run_id?: string;
  title: string;
  problem: string;
  target_customer: string;
  evidence: string[];
  mvp_scope: string[];
  architecture: string;
  tags: string[];
  score: ScoreBreakdown;
  stress_test?: StressTest;
  citations?: PublicCitation[];
}
export interface PlanningWorksheet extends Decisions {
  id: string;
  workspace_id: string;
  opportunity_id: string;
  sections: ClarifyingPrompt[];
  completion_pct: number;
}
export interface ProjectShare {
  project_id: string;
  email: string;
  role: "viewer" | "editor";
}
export interface LicenseStatus {
  status: string;
  expires_at: string | null;
  source: "local" | "admin" | "unavailable";
}
export interface VibeHandoffBundle {
  api_version: "1";
  project: Opportunity & {
    worksheets: PlanningWorksheet[];
    research?: ResearchInput;
  };
  markdown: string;
}
export { Failure } from "./failure.ts";
export const id = () => crypto.randomUUID();
export const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (v) => v.toString(16).padStart(2, "0")).join(
    "",
  );
export const digest = async (s: string) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
export type Body = Record<string, unknown>;
