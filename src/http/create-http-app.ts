import {ReviewSetService} from "../application/review-sets.js";
import {reviewChange} from "../core/review-sets.js";
import {
  buildOAuthProtectedResourceMetadata,
  getOAuthProtectedResourceMetadataUrl,
  oauthMetadataResponse,
  type OAuthMetadata,
} from "@modelcontextprotocol/server";
import {Clock, Effect, Exit, Redacted, type Tracer} from "effect";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {routePath} from "hono/route";
import { z } from "zod";

import {
  type ApplicationServices,
  type ApplicationRuntime,
  runApplicationEffect,
} from "../application/application-runtime.js";
import {ActivityService} from "../application/activity.js";
import {PrincipalActivityService} from "../application/principal-activity.js";
import {createVersionDocuments} from "../application/version-documents.js";
import {
  type CreateStagedUploadCommand,
  type CommitStagedUploadResult,
  StagedUploadService,
} from "../application/staged-upload.js";
import { AuthenticationService } from "../application/authentication.js";
import {
  digestIdentitySecret,
  identitySecretsEqual,
  InstallationAccessService,
} from "../application/installation-access.js";
import { InteractiveLoginService } from "../application/interactive-login.js";
import { InvitationService } from "../application/invitations.js";
import {
  InviteRateLimiter,
  type InviteRateLimitPolicy,
} from "./invite-rate-limiter.js";
import { ProjectManagementService } from "../application/project-management.js";
import {
  AccessAdministrationService,
  type ExplainedAccess,
} from "../application/access-administration.js";
import {
  allPermissions,
  projectAccessModes,
  projectRoles,
} from "../core/permissions.js";
import {ProjectGitHistoryService} from
  "../application/project-git-history.js";
import {
  defaultGitCloneCredentialTtlSeconds,
  GitHistoryAccessService,
  maximumGitCloneCredentialTtlSeconds,
  minimumGitCloneCredentialTtlSeconds,
} from "../application/git-history-access.js";
import {
  AgentDispatchService,
  type ConnectedRegisteredAgent,
} from "../application/agent-dispatch.js";
import {
  ArtifactCommentService,
  type CommentThreadDetails,
  type ListCommentThreadsCommand,
  type ReadCommentThreadCommand,
  type UpdateCommentThreadCommand,
} from "../application/artifact-comments.js";
import {
  type ArtifactDetails,
  type ArtifactVersionDetails,
  ArtifactManagementService,
} from "../application/artifact-management.js";
import {
  type MakePublicLinkPrivateResult,
  PublicLinkAdministrationService,
  type PublicLinkInventoryPage,
} from "../application/public-link-administration.js";
import {
  type ArtifactComparison,
  CompareArtifactService,
} from "../application/compare-artifact.js";
import {
  ContentAccessService,
  isPreviewLeaseToken,
} from "../application/content-access.js";
import {
  isLiveContentToken,
  LinkedArtifactService,
  type LinkedPublication,
  liveContentToken,
  type LiveReadGrant,
} from "../application/linked-artifacts.js";
import {GuestReviewService} from "../application/guest-review.js";
import {ShareLinkService} from "../application/share-links.js";
import type {ShareLink} from "../core/share-links.js";
import {GuestAdmissionLimiter, GuestRateLimiter} from "./guest-rate-limiter.js";
import {
  ArtifactNotFound,
  AuthenticationRequired,
  AuthorizationDenied,
  type ArtifactServerFailure,
  CapabilityUnavailable,
  ContentBootstrapRejected,
  errorCodes,
  GuestRateLimited,
  GuestSessionRequired,
  InvalidPagination,
  ShareLinkNotFound,
  InviteRejected,
  isArtifactServerFailure,
  VersionNotFound,
} from "../core/errors.js";
import type {
  AdministeredApiKey,
  IssuedApplicationSession,
  ListedMember,
} from "../core/installation-identity.js";
import {
  browserAccessModes,
  type BrowserAccess,
} from "../core/browser-access.js";
import {
  membershipRoles,
  principalCapabilities,
  type Principal,
} from "../core/identity.js";
import {
  accessSettings,
  agentBeaconStates,
  type AgentDispatchPage,
  type AgentDispatchRecord,
  agentDispatchStates,
  agentEvidenceKinds,
  agentProtocolVersion,
  commentClearScopes,
  type ArtifactActionPage,
  type ArtifactDeletion,
  type ArtifactPage,
  type ArtifactState,
  type ArtifactVersion,
  commentThreadStates,
  type CommentThreadPage,
  type CommentThreadRecord,
  type CommentThreadState,
  dispatchedThreadFilters,
  type ManifestEntry,
  type PageCursor,
  type PublishedVersion,
  type RegisteredAgentRecord,
  type SourceBindingRecord,
  type VersionContent,
  type VersionRecord,
} from "../core/model.js";
import type { BlobStore } from "../core/ports.js";
import {
  disabledGitHistoryCapability,
  fixedGitHistoryCapabilityReader,
  type GitHistoryCapabilityReader,
} from "../git-history/git-history-capability.js";
import {
  decideByteRange,
  ifRangeAllowsPartialResponse,
} from "./byte-range.js";
import {permitsSpaEntryFallback} from "./spa-navigation.js";
import {
  defaultActivityPageSize,
  maximumActivityPageSize,
  maximumActivityPersonFilters,
  maximumActivityProjectFilters,
  maximumActivitySearchCharacters,
  maximumCommentPageSize,
  maximumDeclaredFiles,
  maximumUploadPlanRequestBytes,
} from "../core/publishing-limits.js";
import {
  manifestPathFromUrl,
  parseManifestPath,
} from "../manifest/create-manifest.js";
import {
  createMcpHttpAdapter,
  type McpHttpAdapterDependencies,
} from "../mcp/create-mcp-http-adapter.js";
import {
  artifactBrowserUrl,
  artifactReviewUrl,
  contentBootstrapBrowserUrl,
  previewLeaseBrowserUrl,
  versionBrowserUrl,
  versionFileBrowserUrl,
} from "./artifact-http-links.js";
import {cacheablePreviewLeaseStatuses, previewLeaseCacheControl} from "./preview-lease-cache.js";
import {artifactServerFailureResponse} from "./artifact-http-failure.js";
import {attachmentContentDisposition} from "./content-disposition.js";
import {declaredBodyLimit} from "./declared-body-limit.js";
import {observeHttpRequest} from "../observability/application-observability.js";
import {summarizeFailureCause} from "../observability/failure-cause-summary.js";
import {
  createVersionArchive,
  versionArchiveFilename,
} from "./version-archive.js";
import type {
  RuntimeLifecycle,
  RuntimeLifecycleState,
} from "../lifecycle/runtime-readiness.js";
import {
  appendAcceptEncodingVary,
  negotiateContentCoding,
} from "./content-encoding.js";
import type {ContentVariantDelivery} from "../application/content-variants.js";
import {
  type ContentVariantMapping,
  isVariantEligible,
} from "../core/content-variants.js";
import {LibraryCatalogService} from "../application/library-catalog.js";

const maximumJsonRequestBytes = 1_500_000;
const accessSettingSchema = z.enum([
  accessSettings.accountRequired,
  accessSettings.publicLink,
]);
const artifactTagsSchema = z.array(z.string()).default([]);
const projectIdSchema = z.string().trim().min(1).max(200);
const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
}).strict();
const renameProjectSchema = createProjectSchema;
const shareSessionBodySchema = z.object({token: z.string().min(1).max(200)}).strict();
const guestIdentityBodySchema = z.object({
  contactEmail: z.string().max(320).nullable(),
  displayName: z.string().max(200),
}).strict();
const guestThreadPageQuerySchema = z.object({
  cursor: z.string().max(1_024).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const shareLinkTargetSchema = z.discriminatedUnion("kind", [
  z.object({kind: z.literal("latest")}).strict(),
  z.object({kind: z.literal("pinned"), versionId: z.string().min(1).max(200)}).strict(),
]);
const shareLinkBodySchema = z.object({
  expiresAt: z.iso.datetime().nullable(),
  label: z.string().max(200),
  permissions: z.array(z.enum(["artifact.view", "comment.read", "comment.write"])).min(1).max(3),
  target: shareLinkTargetSchema,
}).strict();
const shareLinkUpdateBodySchema = shareLinkBodySchema.extend({expectedRevision: z.number().int().positive()}).strict();
const shareLinkRotateBodySchema = z.object({expectedRevision: z.number().int().positive()}).strict();
const shareLinkPageQuerySchema = z.object({
  cursor: z.string().max(1_024).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const permissionSchema = z.enum(allPermissions);
const projectRoleSchema = z.enum(Object.values(projectRoles));
const accessPolicyBodySchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  policy: z.object({
    members: z.object({memberCeiling: z.array(permissionSchema).nullable()}).strict(),
    projects: z.object({defaultMode: z.enum(Object.values(projectAccessModes))}).strict(),
    shareLinks: z.object({
      enabled: z.boolean(),
      guestPermissionsMax: z.array(permissionSchema),
      linkCreators: z.enum(["sharers", "administrators"]),
      maxExpiryDays: z.number().int().min(1).max(3_650).nullable(),
    }).strict(),
  }).strict(),
}).strict();
const projectAccessBodySchema = z.object({
  accessMode: z.enum(Object.values(projectAccessModes)),
  confirmMembersLosingAccess: z.number().int().nonnegative().nullable(),
  defaultMemberRole: projectRoleSchema,
  expectedRevision: z.number().int().nonnegative(),
}).strict();
const grantBodySchema = z.object({
  add: z.array(permissionSchema).max(allPermissions.length * 2),
  expectedRevision: z.number().int().positive().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  remove: z.array(permissionSchema).max(allPermissions.length * 2),
  role: projectRoleSchema,
}).strict();
const grantRevisionQuerySchema = z.object({expectedRevision: z.coerce.number().int().positive()});
const accessSubjectQuerySchema = z.object({subject: z.string().trim().min(1).max(200).optional()});
const setProjectGitHistorySchema = z.discriminatedUnion("enabled", [
  z.object({enabled: z.literal(false)}).strict(),
  z.object({
    confirmEstimate: z.literal(true),
    enabled: z.literal(true),
  }).strict(),
]);
const declaredFileSchema = z.object({
  mediaType: z.string().trim().min(1).max(200),
  path: z.string().min(1).max(1_024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).strict();
const createUploadSchema = z.object({
  entryPath: z.string().min(1).max(1_024),
  files: z.array(declaredFileSchema).min(1).max(maximumDeclaredFiles),
  projectId: projectIdSchema.optional(),
  routingMode: z.enum(["static", "spa"]).default("static"),
}).strict();
const commitUploadSchema = z.object({
  target: z.discriminatedUnion("kind", [
    z.object({
      accessSetting: accessSettingSchema.default(accessSettings.accountRequired),
      kind: z.literal("new_artifact"),
      name: z.string().min(1).max(200),
      tags: artifactTagsSchema,
    }).strict(),
    z.object({
      artifactId: z.string().min(1).max(200),
      expectedCurrentVersionId: z.string().min(1).max(200),
      kind: z.literal("new_version"),
      stage: z.boolean().optional(),
    }).strict(),
  ]),
}).strict();
const contentTokenSchema = z
  .string()
  .min(16)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/u);
const bearerSchema = z
  .string()
  .regex(/^Bearer [A-Za-z0-9._~-]+$/u)
  .transform((value) => value.slice("Bearer ".length));
const contentSessionTokenSchema = z
  .string()
  .min(32)
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/u);
const contentBootstrapQueryParameter = "__artifact_bootstrap";
const contentSessionCookieName = "__Host-artifact_content";
const loopbackContentSessionCookieName = "artifact_content";
const linkArtifactSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  path: z.string().min(1).max(4_096),
  projectId: projectIdSchema.optional(),
}).strict();
const captureArtifactSchema = z.object({
  expectedCurrentVersionId: z.string().min(1).max(200),
}).strict();
const relinkArtifactSchema = z.object({
  expectedSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  path: z.string().min(1).max(4_096),
}).strict();
const versionListQuerySchema = z.object({
  filter: z.enum(["accepted", "candidates", "all"]).default("accepted"),
});
const closeCandidateSchema = z.object({
  outcome: z.enum(["rejected", "superseded"]).default("rejected"),
}).strict();
const restoreVersionSchema = z.object({
  expectedCurrentVersionId: z.string().min(1).max(200),
  versionId: z.string().min(1).max(200),
});
const changeAccessSchema = z.object({
  accessSetting: accessSettingSchema,
  expectedCurrentVersionId: z.string().min(1).max(200),
});
const renameArtifactSchema = z.object({
  expectedCurrentVersionId: z.string().min(1).max(200),
  expectedName: z.string().max(200),
  name: z.string(),
}).strict();
const changeTagsSchema = z.object({
  expectedCurrentVersionId: z.string().min(1).max(200),
  tags: artifactTagsSchema,
});
const comparisonQuerySchema = z.object({
  fromVersionId: z.string().min(1).max(200),
  toVersionId: z.string().min(1).max(200),
});
const manifestEntryPathSchema = z.string().min(1).max(1_024);
// The comment service is the single body authority: it measures the trimmed
// body and answers with INVALID_COMMENT, so the wire schema only fixes the type.
const commentBodySchema = z.string();
const commentStateSchema = z.enum([
  commentThreadStates.open,
  commentThreadStates.resolved,
]);
const createCommentThreadSchema = z.object({
  anchor: z.unknown().optional(),
  body: commentBodySchema,
  path: manifestEntryPathSchema.optional(),
}).strict();
const updateCommentThreadSchema = z.object({
  anchor: z.unknown().optional(),
  body: commentBodySchema.optional(),
  state: commentStateSchema.optional(),
}).strict();
const createCommentReplySchema = z.object({
  body: commentBodySchema,
}).strict();
const updateCommentReplySchema = createCommentReplySchema;
const guestUpdateThreadSchema = z.object({
  body: commentBodySchema.optional(),
  state: commentStateSchema.optional(),
}).strict().refine((body) => (body.body === undefined) !== (body.state === undefined), {
  message: "Change either the body or the state.",
});
const dispatchedThreadFilterSchema = z.enum([
  dispatchedThreadFilters.exclude,
  dispatchedThreadFilters.include,
  dispatchedThreadFilters.only,
]);
const commentPageQuerySchema = z.object({
  cursor: z.string().max(1_024).optional(),
  // The default hides dispatched threads, which is what makes a send
  // consumptive for every existing client without a change on its side.
  dispatched: dispatchedThreadFilterSchema.default(
    dispatchedThreadFilters.exclude,
  ),
  limit: z.coerce.number().int().min(1).max(maximumCommentPageSize).default(50),
  // Client-known comment revision; a matching value short-circuits to an empty page.
  revision: z.coerce.number().int().nonnegative().optional(),
  since: z.iso.datetime().optional(),
  state: commentStateSchema.optional(),
  versionId: z.string().min(1).max(200).optional(),
});
// The dispatch service is the single bounds authority: it trims and measures
// agent text, bundle size, and notes, then answers with INVALID_DISPATCH, so
// the wire schemas below only fix the types.
const agentTextSchema = z.string();
const agentIdSchema = z.string().min(1).max(200);
// Unknown capability keys are ignored for forward compatibility, which is
// exactly what the default object schema does: strip them.
const agentCapabilitiesSchema = z.object({
  beacon: z.boolean().optional(),
  evidence: z.enum([
    agentEvidenceKinds.channel,
    agentEvidenceKinds.mailbox,
    agentEvidenceKinds.native,
  ]).optional(),
});
const registerAgentSchema = z.object({
  agentSessionId: agentTextSchema.nullable().optional(),
  capabilities: agentCapabilitiesSchema.optional(),
  connectionKey: agentTextSchema.optional(),
  displayName: agentTextSchema,
  // The dispatch service validates the slug shape and answers 422.
  kind: agentTextSchema,
  workingDirectory: agentTextSchema,
}).strict();
const agentActivitySchema = z.object({
  // Accepted for forward compatibility; the beacon stores state + time only.
  dispatchId: agentIdSchema.optional(),
  state: z.enum([
    agentBeaconStates.idle,
    agentBeaconStates.replying,
    agentBeaconStates.thinking,
  ]),
}).strict();
const clearCommentThreadsSchema = z.object({
  state: z.enum([commentClearScopes.all, commentClearScopes.resolved]),
  versionId: z.string().min(1).max(200).optional(),
}).strict();
// The wait is clamped rather than refused: the contract already permits an
// early answer, so an over-eager client gets the server cap, not an error.
const claimDispatchQuerySchema = z.object({
  wait: z.coerce.number().int().min(0).default(0),
});
const createAgentDispatchSchema = z.object({
  agentId: agentIdSchema,
  note: agentTextSchema.nullable().optional(),
  projectId: projectIdSchema.optional(),
  threadIds: z.array(agentTextSchema),
}).strict();
const reportDispatchDeliveredSchema = z.object({
  agentId: agentIdSchema.optional(),
}).strict();
const reportDispatchFailedSchema = z.object({
  agentId: agentIdSchema.optional(),
  reason: agentTextSchema,
}).strict();
const agentDispatchStateSchema = z.enum([
  agentDispatchStates.addressed,
  agentDispatchStates.canceled,
  agentDispatchStates.claimed,
  agentDispatchStates.delivered,
  agentDispatchStates.failed,
  agentDispatchStates.queued,
]);
const agentDispatchPageQuerySchema = z.object({
  agentId: agentIdSchema.optional(),
  cursor: z.string().max(1_024).optional(),
  limit: z.coerce.number().int().min(1).max(maximumCommentPageSize).default(50),
  state: agentDispatchStateSchema.optional(),
});
const versionFileQuerySchema = z.object({
  path: manifestEntryPathSchema,
});
const deleteArtifactSchema = z.object({
  expectedCurrentVersionId: z.string().min(1).max(200),
});
const pageQuerySchema = z.object({
  cursor: z.string().max(1_024).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  search: z.string().max(200).optional(),
});
const artifactPageQuerySchema = pageQuerySchema.extend({
  comments: z.enum(["all", "with", "without"]).default("all"),
  sort: z.enum(["comments", "newest"]).default("newest"),
  tags: z.array(z.string().max(200)).max(20).default([]),
});
const publicLinksPageQuerySchema = pageQuerySchema.omit({search: true});
/** Activity filters name projects by identifier only; path-shaped values are refused. */
const activityProjectFilterSchema = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/u);
/** The people filter names principals by identifier only (`member_…`, `service:key_…`); path-shaped values are refused. */
const activityPersonFilterSchema = z.string().regex(/^[A-Za-z0-9_:-]{1,200}$/u);
const activityFiltersSchema = z.object({
  person: z.array(activityPersonFilterSchema).max(maximumActivityPersonFilters)
    .default([]),
  project: z.array(activityProjectFilterSchema).max(maximumActivityProjectFilters)
    .default([]),
  q: z.string().max(maximumActivitySearchCharacters).optional(),
  segment: z.enum(["all", "needs_you", "with_agent"]).default("all"),
  type: z.array(z.enum(["access", "admin", "agents", "comments", "versions"]))
    .max(5).default([]),
});
const activityQuerySchema = activityFiltersSchema.extend({
  cursor: z.string().max(1_024).optional(),
  limit: z.coerce.number().int().min(1).max(maximumActivityPageSize)
    .default(defaultActivityPageSize),
});
const makePublicLinkPrivateItemSchema = z.object({
  artifactId: z.string().min(1).max(200),
  expectedCurrentVersionId: z.string().min(1).max(200),
  idempotencyKey: z.string().min(16).max(200),
  projectId: projectIdSchema,
}).strict();
const issueGitCloneCredentialSchema = z.object({
  ttlSeconds: z.number().int().min(minimumGitCloneCredentialTtlSeconds)
    .max(maximumGitCloneCredentialTtlSeconds)
    .default(defaultGitCloneCredentialTtlSeconds),
}).strict();
const makePublicLinksPrivateSchema = z.object({
  items: z.array(makePublicLinkPrivateItemSchema).min(1).max(100),
}).strict().superRefine(({items}, context) => {
  const seen = new Set<string>();
  for (const item of items) {
    const identity = `${item.projectId}\0${item.artifactId}`;
    if (seen.has(identity)) {
      context.addIssue({
        code: "custom",
        message: "A public-link bulk request cannot repeat an artifact.",
        path: ["items"],
      });
      return;
    }
    seen.add(identity);
  }
});
const pageCursorSchema = z.object({
  createdAt: z.string().min(1).max(100),
  id: z.string().min(1).max(200),
  rank: z.number().int().nonnegative().optional(),
}).strict();
const pageCursorTokenSchema = z.string()
  .min(1)
  .max(1_024)
  .regex(/^[A-Za-z0-9_-]+$/u);
const memberRoleSchema = z.enum([
  membershipRoles.administrator,
  membershipRoles.member,
]);
const admitMemberSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  email: z.email().max(320),
  role: memberRoleSchema.default(membershipRoles.member),
});
const inviteLifetimeSchema = z.enum(["24h", "7d", "30d"]);
const inviteDestinationSchema = z.object({
  artifactId: z.string().min(1).max(200),
  projectId: z.string().min(1).max(200),
  versionId: z.string().min(1).max(200),
}).strict();
const createInviteSchema = z.discriminatedUnion("kind", [
  z.object({
    email: z.string().trim().min(3).max(320),
    expiresIn: inviteLifetimeSchema,
    kind: z.literal("person"),
    opens: inviteDestinationSchema.optional(),
    role: memberRoleSchema.default(membershipRoles.member),
  }).strict(),
  z.object({
    expiresIn: inviteLifetimeSchema,
    kind: z.literal("link"),
    maxUses: z.number().int(),
    opens: inviteDestinationSchema.optional(),
    role: memberRoleSchema.default(membershipRoles.member),
  }).strict(),
]);
const inviteTokenBodySchema = z.object({
  forceSignIn: z.boolean().default(false),
  token: z.string().min(1).max(512),
}).strict();
const principalCapabilitySchema = z.enum([
  principalCapabilities.connectAgents,
  principalCapabilities.createArtifact,
  principalCapabilities.issueContentSession,
  principalCapabilities.manageAnyArtifact,
  principalCapabilities.manageProjects,
  principalCapabilities.publishAnyArtifact,
  principalCapabilities.readArtifacts,
  principalCapabilities.writeComments,
]);
const issueApiKeySchema = z.object({
  capabilities: z.array(principalCapabilitySchema).min(1),
  expiresAt: z.iso.datetime(),
  memberId: z.string().trim().min(1).max(200).optional(),
  name: z.string().trim().min(1).max(200),
  projectIds: z.array(projectIdSchema).max(100).default([]),
});
const localLoginQuerySchema = z.object({
  token: z.string().min(32).max(200),
});
const interactiveLoginQuerySchema = z.object({
  returnTo: z.string().max(1_024).default("/api/v1/session"),
});
const interactiveCallbackSchema = z.object({
  code: z.string().min(1).max(4_096),
  state: z.string().min(16).max(4_096),
});
const sessionTokenSchema = z.string().min(32).max(200)
  .regex(/^[A-Za-z0-9_-]+$/u);
const csrfTokenSchema = sessionTokenSchema;
const applicationSessionCookie = "artifact_session";
const applicationCsrfCookie = "artifact_csrf";
const loginHandshakeCookie = "artifact_login";
const secureApplicationSessionCookie = "__Host-artifact_session";
const secureApplicationCsrfCookie = "__Host-artifact_csrf";
const secureLoginHandshakeCookie = "__Host-artifact_login";
const loginHandshakeMaxAgeSeconds = 10 * 60;
/** Upper bound on one held claim poll, per the dispatch transport contract. */
const maximumClaimWaitSeconds = 25;
/** Spacing of the bounded re-checks inside one held claim poll. */
const claimRecheckIntervalMilliseconds = 1_000;

interface HttpEnvironment {
  readonly Variables: {
    readonly authenticationMethod: "bearer" | "session";
    readonly principal: Principal;
    readonly requestId: string;
    readonly requestSpan: Tracer.Span;
    readonly sessionCsrfDigest: string | null;
    readonly sessionToken: string | null;
  };
}

export interface HttpAppDependencies {
  readonly apiOAuthResource?: ApiOAuthResourceConfiguration;
  readonly applicationRuntime: ApplicationRuntime;
  readonly blobs: BlobStore;
  /** Browser authentication policy fixed by the deployment entrypoint. */
  readonly browserAccess: BrowserAccess;
  readonly completedRequestLogSampleRate: number;
  readonly contentDomain: string;
  /**
   * Finds stored Brotli variants of eligible version content. Node runtimes
   * supply it; the Workers runtime leaves it absent because its edge compresses.
   */
  readonly contentVariants?: ContentVariantDelivery;
  /** Server-only credential accepted from the co-launched Vite proxy. */
  readonly developmentProxyCredential?: Redacted.Redacted;
  /** Secret-free optional Git state exposed through authenticated discovery. */
  readonly gitHistory?: GitHistoryCapabilityReader;
  /**
   * Advertises the linked-artifact capability (local deployment with
   * `ARTIFACT_SERVER_LINKED_FILES=on`). The enabled application service is
   * the enforcing guard; this flag only shapes discovery and fast gating.
   */
  readonly linkedArtifacts?: boolean;
  /** Waits between preparation re-runs in one MCP commit; tests shorten them. */
  readonly mcpCommitPreparationDelays?: McpHttpAdapterDependencies["commitPreparationDelays"];
  readonly mcpOAuthResource?: McpOAuthResourceConfiguration;
  readonly readiness?: ReadinessProbe;
  readonly runtimeLifecycle?: RuntimeLifecycle;
  readonly trustedApplicationOrigin: string | null;
  /** Failed invite lookups tolerated per window; the default suits production. */
  readonly inviteRateLimit?: InviteRateLimitPolicy;
  readonly webAssets?: WebAssetStore;
}

/** RFC 9728 metadata for the separately audience-bound HTTP API resource. */
export interface ApiOAuthResourceConfiguration {
  readonly authorizationServers: readonly [string, ...string[]];
  readonly resource: string;
}

/** WorkOS metadata and exact audience for the hosted MCP protected resource. */
export interface McpOAuthResourceConfiguration {
  readonly authorizationServerMetadata: OAuthMetadata;
  readonly resource: string;
}

/** Machine-readable result of one declared runtime dependency probe. */
export interface ReadinessComponent {
  readonly latencyMilliseconds: number;
  readonly status: "ready" | "unavailable";
}

/** Current readiness of the runtime dependencies required to serve requests. */
export interface ReadinessReport {
  readonly components: {
    readonly configuration: ReadinessComponent;
    readonly database: ReadinessComponent;
    readonly migrations: ReadinessComponent;
    readonly objectStorage: ReadinessComponent;
  };
  readonly status: "ready" | "not_ready";
  readonly lifecycle?: RuntimeLifecycleState;
}

/** Probe external-storage dependencies without changing application state. */
export type ReadinessProbe = () => Promise<ReadinessReport>;

/** Static management-application assets supplied by one deployment boundary. */
export interface WebAssetStore {
  readonly fetch: (
    assetPath: string,
    method: "GET" | "HEAD",
  ) => Promise<Response | null>;
}

export function createHttpApp(
  dependencies: HttpAppDependencies,
): Hono<HttpEnvironment> {
  const app = new Hono<HttpEnvironment>();
  const applicationHostname = dependencies.trustedApplicationOrigin === null
    ? null
    : new URL(dependencies.trustedApplicationOrigin).hostname;
  const mcpAllowedHostnames = applicationHostname === null
    ? ["localhost", "127.0.0.1", "[::1]"]
    : [applicationHostname];
  const gitHistory = dependencies.gitHistory ?? fixedGitHistoryCapabilityReader(
    disabledGitHistoryCapability(),
  );
  // Views and provenance outcomes are pure functions of immutable version
  // bytes, so one reader per process serves every request and the MCP adapter.
  const versionDocuments = createVersionDocuments({blobs: dependencies.blobs});
  const linkedArtifacts = linkedArtifactsAvailable(dependencies);
  const mcpDependencies: McpHttpAdapterDependencies = {
    allowedHostnames: mcpAllowedHostnames,
    allowedOriginHostnames: mcpAllowedHostnames,
    applicationOrigin: dependencies.trustedApplicationOrigin,
    applicationRuntime: dependencies.applicationRuntime,
    contentDomain: dependencies.contentDomain,
    gitHistory,
    linkedArtifacts,
    mode: dependencies.trustedApplicationOrigin === null ? "local" : "remote",
    oauthResource: dependencies.mcpOAuthResource?.resource ?? null,
    versionDocuments,
  };
  const mcp = createMcpHttpAdapter(
    dependencies.mcpCommitPreparationDelays === undefined
      ? mcpDependencies
      : {
        ...mcpDependencies,
        commitPreparationDelays: dependencies.mcpCommitPreparationDelays,
      },
  );
  const inviteLimiter = new InviteRateLimiter(dependencies.inviteRateLimit);
  const boundedJsonBody = declaredBodyLimit({
    maxSize: maximumJsonRequestBytes,
    onError: (context) =>
      context.json(
        {
          error: {
            code: errorCodes.invalidInput,
            message: "The JSON request body exceeds the local API limit.",
          },
        },
        413,
      ),
  });
  const boundedUploadPlanBody = declaredBodyLimit({
    maxSize: maximumUploadPlanRequestBytes,
    onError: (context) =>
      context.json(
        {
          error: {
            code: errorCodes.invalidInput,
            message: "The file-upload plan exceeds the API limit.",
          },
        },
        413,
      ),
  });
  const boundedMcpBody = declaredBodyLimit({
    maxSize: maximumUploadPlanRequestBytes,
    onError: (context) =>
      context.json(
        {
          error: {
            code: -32_600,
            message: "The MCP request exceeds the request limit.",
          },
          id: null,
          jsonrpc: "2.0" as const,
        },
        413,
      ),
  });

  app.use("*", async (context, next) => {
    const requestId = crypto.randomUUID();
    const startedAt = performance.now();
    const method = safeHttpMethod(context.req.method);
    const requestSpan = await dependencies.applicationRuntime.runPromise(
      Effect.makeSpan("http.request", {
        attributes: {"http.request.method": method},
        kind: "server",
      }),
    );
    context.set("requestId", requestId);
    context.set("requestSpan", requestSpan);
    try {
      await next();
    } finally {
      // Stamped after the handler so raw `Response` routes and error
      // responses, which never see prepared context headers, still carry it.
      stampRequestId(context, requestId);
      const status = context.res.status;
      const matchedRoute = safeMatchedRoute(context);
      const protocol = matchedRoute === "/mcp" ? "mcp" : "http";
      const durationMilliseconds = performance.now() - startedAt;
      try {
        await runHttpApplicationEffect(
          context,
          dependencies,
          observeHttpRequest({
            completedRequestLogSampleRate:
              dependencies.completedRequestLogSampleRate,
            durationMilliseconds,
            method,
            protocol,
            requestId,
            route: matchedRoute,
            status,
          }),
        );
      } finally {
        requestSpan.attribute("http.route", matchedRoute);
        requestSpan.attribute("http.response.status_code", status);
        requestSpan.attribute("network.protocol.name", protocol);
        requestSpan.attribute("request.id", requestId);
        const endTime = await dependencies.applicationRuntime.runPromise(
          Clock.currentTimeNanos,
        );
        requestSpan.end(
          endTime,
          status >= 500
            ? Exit.fail(new HttpServerFailureStatus(status))
            : Exit.succeed(status),
        );
      }
    }
  });

  app.use("*", async (context, next) => {
    const requestUrl = new URL(context.req.url);
    const contentToken = tokenFromContentHost(
      requestUrl.hostname,
      dependencies.contentDomain,
    );
    if (contentToken !== null) {
      if (isPreviewLeaseToken(contentToken)) {
        return servePreviewLeaseContent(
          context,
          requestUrl,
          contentToken,
          dependencies,
        );
      }
      if (isContentBootstrapRequest(requestUrl)) {
        return exchangeContentBootstrap(
          context,
          requestUrl,
          contentToken,
          dependencies,
        );
      }
      // A live-origin host is artifact-scoped: it streams a linked source's
      // current bytes to authenticated local members and never serves any
      // immutable version route. Everywhere the capability is absent the
      // application service answers the stable capability-unavailable shape.
      if (isLiveContentToken(contentToken)) {
        return serveLiveContent(
          context,
          contentToken,
          context.req.header("cookie"),
          dependencies,
        );
      }
      return serveVersionContent(
        context,
        requestUrl,
        contentToken,
        context.req.header("cookie"),
        dependencies,
      );
    }
    // A separate content domain is untrusted artifact territory: a host under
    // it that is not an exact content-token host never reaches application
    // routes, OAuth metadata, MCP, or login.
    if (isUntrustedContentDomainHost(requestUrl.hostname, dependencies.contentDomain, applicationHostname)) {
      return context.notFound();
    }
    return next();
  });

  // OAuth metadata is application surface, so it registers after the content
  // host gate: a content host never answers protected-resource or
  // authorization-server metadata.
  if (dependencies.mcpOAuthResource !== undefined) {
    const resourceServerUrl = new URL(
      dependencies.mcpOAuthResource.resource,
    );
    const metadataOptions = {
      oauthMetadata:
        dependencies.mcpOAuthResource.authorizationServerMetadata,
      resourceName: "Artifact Server MCP",
      resourceServerUrl,
    };
    const protectedMetadata = {
      ...buildOAuthProtectedResourceMetadata(metadataOptions),
      bearer_methods_supported: ["header"],
    };
    const protectedMetadataPath = new URL(
      getOAuthProtectedResourceMetadataUrl(resourceServerUrl),
    ).pathname;
    app.get(
      protectedMetadataPath,
      (context) => context.json(protectedMetadata),
    );
  }

  app.use("*", async (context, next) => {
    if (dependencies.mcpOAuthResource !== undefined) {
      const response = oauthMetadataResponse(
        context.req.raw,
        {
          oauthMetadata:
            dependencies.mcpOAuthResource.authorizationServerMetadata,
          resourceName: "Artifact Server MCP",
          resourceServerUrl: new URL(dependencies.mcpOAuthResource.resource),
        },
      );
      if (response !== undefined) {
        context.res = response;
        return;
      }
    }
    await next();
  });

  app.on(["GET", "HEAD"], "/assets/*", (context) =>
    serveWebAsset(
      context,
      dependencies,
      new URL(context.req.url).pathname,
      "static-asset",
    ));

  app.on(
    ["GET", "HEAD"],
    "/review-frame",
    (context) =>
      serveWebAsset(context, dependencies, "/review-frame.html", "review-frame"),
  );

  // A share page carries its token in the URL: it must never be cached, indexed or sent as a
  // referrer. Registered before /review/* so a reload of /review/shared/:linkId keeps these headers.
  const shareShell = async (context: Context<HttpEnvironment>) => {
    const shell = await serveWebAsset(context, dependencies, "/review.html", "application-shell");
    const headers = new Headers(shell.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    return new Response(shell.body, {headers, status: shell.status});
  };
  app.on(["GET", "HEAD"], "/s/:token", shareShell);
  app.on(["GET", "HEAD"], "/review/shared/:linkId", shareShell);

  app.on(
    ["GET", "HEAD"],
    ["/review", "/review/*"],
    (context) =>
      serveWebAsset(context, dependencies, "/review.html", "application-shell"),
  );

  app.on(["GET", "HEAD"], "/workbench", (context) => {
    const requestUrl = new URL(context.req.url);
    return context.redirect(`/review${requestUrl.search}`, 308);
  });

  app.on(["GET", "HEAD"], "/", (context) => {
    const requestUrl = new URL(context.req.url);
    return context.redirect(`/review${requestUrl.search}`, 308);
  });
  app.on(["GET", "HEAD"], "/projects", (context) =>
    redirectWithRequestQuery(context, "/review/projects"));
  app.on(["GET", "HEAD"], "/administration/members", (context) =>
    redirectWithRequestQuery(context, "/review/settings/members"));
  app.on(["GET", "HEAD"], "/administration/api-keys", (context) =>
    redirectWithRequestQuery(context, "/review/settings/api-keys"));
  app.on(["GET", "HEAD"], "/administration/public-links", (context) =>
    redirectWithRequestQuery(context, "/review/settings/public-links"));
  app.on(["GET", "HEAD"], "/projects/:projectId/artifacts", (context) => {
    return redirectToReview(context, {project: context.req.param("projectId")});
  });
  app.on(["GET", "HEAD"], "/projects/:projectId/artifacts/:artifactId", (context) => {
    return redirectToReview(context, {
      artifact: context.req.param("artifactId"),
      project: context.req.param("projectId"),
    });
  });
  app.on(
    ["GET", "HEAD"],
    "/projects/:projectId/artifacts/:artifactId/versions/:versionId/review",
    (context) => {
      return redirectToReview(context, {
        artifact: context.req.param("artifactId"),
        project: context.req.param("projectId"),
        version: context.req.param("versionId"),
        view: "focus",
      });
    },
  );

  app.use("/api/*", async (context, next) => {
    // The upload URL carries its own authorization, and a gateway client never
    // sees the credential its caller used, so a stray header must not fail it.
    if (isStagedFileUpload(context.req.method, context.req.path)) {
      return next();
    }
    // Guest routes read only the guest cookie; they never see a member credential (ADR 0033).
    if (context.req.path.startsWith(guestApiPrefix)) {
      return next();
    }
    const authorization = context.req.header("authorization");
    if (authorization !== undefined) {
      const parsed = bearerSchema.safeParse(authorization);
      if (!parsed.success) {
        throw new AuthenticationRequired({
          message: "A valid Artifact Server API key is required.",
        });
      }
      const principal = await runHttpApplicationEffect(
        context,
        dependencies,
        AuthenticationService.use((authentication) =>
          authentication.authenticateApiBearer(
            Redacted.make(parsed.data, {label: "bearer-credential"}),
          )
        ),
      );
      context.set("authenticationMethod", "bearer");
      context.set("principal", principal);
      context.set("sessionCsrfDigest", null);
      context.set("sessionToken", null);
      await next();
      recordPrincipalActivityAfterResponse(context, dependencies);
      return;
    }

    const cookieNames = applicationCookieNames(dependencies);
    const parsedSession = sessionTokenSchema.safeParse(
      getCookie(context, cookieNames.session),
    );
    if (!parsedSession.success) {
      throw new AuthenticationRequired({
        message: "A valid application session or API key is required.",
      });
    }
    const authenticated = await runHttpApplicationEffect(
      context,
      dependencies,
      AuthenticationService.use((authentication) =>
        authentication.authenticateApplicationSession(
          Redacted.make(parsedSession.data, {label: "application-session"}),
        )
      ),
    );
    context.set("authenticationMethod", "session");
    context.set("principal", authenticated.principal);
    context.set("sessionCsrfDigest", authenticated.csrfDigest);
    context.set("sessionToken", parsedSession.data);
    if (isUnsafeMethod(context.req.method)) {
      requireBrowserMutationSecurity(context, dependencies);
    }
    await next();
    recordPrincipalActivityAfterResponse(context, dependencies);
  });

  app.all("/mcp", boundedMcpBody, async (context) => {
    const response = await mcp.fetch(requestWithRequestId(context));
    recordPrincipalActivityAfterResponse(context, dependencies);
    return response;
  });

  app.get("/health", (context) =>
    context.json({status: "ok" as const}),
  );

  app.get("/.well-known/oauth-protected-resource/api", (context) => {
    if (dependencies.apiOAuthResource === undefined) return context.notFound();
    return context.json({
      authorization_servers: dependencies.apiOAuthResource.authorizationServers,
      bearer_methods_supported: ["header"],
      resource: dependencies.apiOAuthResource.resource,
      scopes_supported: ["artifactserver"],
    });
  });

  app.get("/ready", async (context) => {
    const lifecycle = dependencies.runtimeLifecycle?.current() ?? "ready";
    if (lifecycle !== "ready") {
      return context.json({lifecycle, status: "not_ready" as const}, 503);
    }
    if (dependencies.readiness === undefined) {
      return context.json({lifecycle, status: "ready" as const});
    }
    const report = await dependencies.readiness();
    return context.json(
      {...report, lifecycle},
      report.status === "ready" ? 200 : 503,
    );
  });

  app.get("/auth/context", (context) => {
    context.header("Cache-Control", "private, no-store");
    return context.json({
      accessMode: dependencies.browserAccess.mode,
      login: {kind: dependencies.browserAccess.loginKind},
    });
  });

  app.post("/auth/local-owner", async (context) => {
    if (dependencies.browserAccess.mode !== browserAccessModes.localOwner) {
      return context.notFound();
    }
    requireLocalOwnerExchangeBoundary(context, dependencies);
    const declaredBodyLength = context.req.header("content-length");
    if (
      (declaredBodyLength !== undefined && declaredBodyLength !== "0")
      || context.req.header("transfer-encoding") !== undefined
    ) {
      return context.json({
        error: {
          code: errorCodes.invalidInput,
          message: "The local-owner session request must have an empty body.",
        },
      }, 422);
    }
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) => access.loginAsLocalOwner()),
    );
    setApplicationSessionCookies(context, dependencies, issued);
    context.header("Cache-Control", "private, no-store");
    context.header("Referrer-Policy", "no-referrer");
    return context.body(null, 204);
  });

  app.post("/auth/local", async (context) => {
    if (dependencies.browserAccess.mode !== browserAccessModes.localOwner) {
      return context.notFound();
    }
    const requestUrl = new URL(context.req.url);
    if (!isLoopbackHostname(requestUrl.hostname)) {
      throw new AuthenticationRequired({
        message: "Local browser login is available only on loopback.",
      });
    }
    const authorization = bearerSchema.safeParse(
      context.req.header("authorization"),
    );
    if (!authorization.success) {
      throw new AuthenticationRequired({
        message: "The local browser-login credential is invalid.",
      });
    }
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.issueLocalBrowserLogin(
          Redacted.make(authorization.data, {
            label: "local-browser-bootstrap",
          }),
        )
      ),
    );
    context.header("Cache-Control", "private, no-store");
    context.header("Referrer-Policy", "no-referrer");
    return context.json({
      expiresAt: issued.expiresAt,
      token: Redacted.value(issued.token),
    }, 201);
  });

  app.get("/auth/local", async (context) => {
    if (dependencies.browserAccess.mode !== browserAccessModes.localOwner) {
      return context.notFound();
    }
    const requestUrl = new URL(context.req.url);
    if (!isLoopbackHostname(requestUrl.hostname)) {
      throw new AuthenticationRequired({
        message: "Local browser login is available only on loopback.",
      });
    }
    const query = localLoginQuerySchema.parse(context.req.query());
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.loginWithLocalBrowserToken(
          Redacted.make(query.token, {label: "local-browser-login"}),
        )
      ),
    );
    setApplicationSessionCookies(context, dependencies, issued);
    context.header("Cache-Control", "private, no-store");
    context.header("Referrer-Policy", "no-referrer");
    return context.redirect("/", 303);
  });

  const inviteRetry = (context: Context<HttpEnvironment>): Response | null => {
    const seconds = inviteLimiter.retryAfterSeconds();
    if (seconds === null) return null;
    context.header("Retry-After", String(seconds));
    context.header("Cache-Control", "private, no-store");
    return context.json({
      error: {code: errorCodes.rateLimited, message: "Too many invite attempts. Try again shortly."},
    }, 429);
  };

  // The limiter only ever answers lookups that failed, so a flood of junk tokens
  // slows guessing without locking out anyone holding a valid link.
  const refuseInvalidInvite = (context: Context<HttpEnvironment>): Response | null => {
    const limited = inviteRetry(context);
    inviteLimiter.noteFailure();
    return limited;
  };

  app.post("/auth/invites/preview", boundedJsonBody, async (context) => {
    requireApplicationOrigin(context, dependencies);
    const body = inviteTokenBodySchema.parse(await context.req.json());
    const preview = await runHttpApplicationEffect(
      context,
      dependencies,
      InvitationService.use((invitations) => invitations.preview(body.token)),
    );
    if (preview.status === "invalid") {
      const limited = refuseInvalidInvite(context);
      if (limited !== null) return limited;
    }
    context.header("Cache-Control", "private, no-store");
    context.header("Referrer-Policy", "no-referrer");
    return context.json(preview);
  });

  app.post("/auth/invites/start", boundedJsonBody, async (context) => {
    requireApplicationOrigin(context, dependencies);
    const body = inviteTokenBodySchema.parse(await context.req.json());
    const plan = await runHttpApplicationEffect(
      context,
      dependencies,
      InvitationService.use((invitations) => invitations.planLogin(body.token, body.forceSignIn)),
    );
    context.header("Cache-Control", "private, no-store");
    context.header("Referrer-Policy", "no-referrer");
    if (plan.kind === "unavailable") {
      if (plan.preview.status === "invalid") {
        const limited = refuseInvalidInvite(context);
        if (limited !== null) return limited;
      }
      return context.json(plan.preview);
    }
    const started = await runHttpApplicationEffect(
      context,
      dependencies,
      InteractiveLoginService.use((login) =>
        login.start(plan.returnTo, {hints: plan.hints, inviteId: plan.inviteId})),
    );
    setLoginHandshakeCookie(context, dependencies, started.handshake);
    return context.json({authorizationUrl: started.authorizationUrl});
  });

  app.on(["GET", "HEAD"], "/join", (context) => redirectWithRequestQuery(context, "/review/join"));

  app.get("/auth/login", async (context) => {
    const query = interactiveLoginQuerySchema.parse(context.req.query());
    const started = await runHttpApplicationEffect(
      context,
      dependencies,
      InteractiveLoginService.use((login) => login.start(query.returnTo)),
    );
    setLoginHandshakeCookie(context, dependencies, started.handshake);
    context.header("Cache-Control", "private, no-store");
    return context.redirect(started.authorizationUrl, 302);
  });

  app.get("/auth/callback", async (context) => {
    const query = interactiveCallbackSchema.parse(context.req.query());
    const handshake = getCookie(
      context,
      applicationCookieNames(dependencies).handshake,
    ) ?? null;
    let completed;
    try {
      completed = await runHttpApplicationEffect(
        context,
        dependencies,
        InteractiveLoginService.use((login) =>
          login.complete({...query, handshake})
        ),
      );
    } catch (error) {
      if (!(error instanceof InviteRejected)) throw error;
      // An invite that admitted no one explains itself on the join screen, never as JSON.
      clearLoginHandshakeCookie(context, dependencies);
      context.header("Cache-Control", "private, no-store");
      context.header("Referrer-Policy", "no-referrer");
      return context.redirect(`/review/join?${new URLSearchParams({outcome: error.outcome})}`, 303);
    }
    clearLoginHandshakeCookie(context, dependencies);
    setApplicationSessionCookies(context, dependencies, completed.issued);
    context.header("Cache-Control", "private, no-store");
    context.header("Referrer-Policy", "no-referrer");
    return context.redirect(completed.returnTo, 303);
  });

  app.get("/api/v1/session", (context) =>
    context.json({
      authenticationMethod: context.get("authenticationMethod"),
      capabilities: {
        gitHistory: gitHistory.read(),
        linkedArtifacts,
      },
      principal: context.get("principal"),
    }));

  app.post("/api/v1/session/logout", async (context) => {
    const sessionToken = context.get("sessionToken");
    if (sessionToken !== null) {
      await runHttpApplicationEffect(
        context,
        dependencies,
        InstallationAccessService.use((access) =>
          access.revokeSession(
            Redacted.make(sessionToken, {label: "application-session"}),
            context.get("principal").id,
          )
        ),
      );
    }
    clearApplicationSessionCookies(context, dependencies);
    return context.body(null, 204);
  });

  app.get("/api/v1/members", async (context) => {
    const members = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.listMembers(context.get("principal"))
      ),
    );
    return context.json({members: members.map(administeredMemberResponse)});
  });

  app.post("/api/v1/members", boundedJsonBody, async (context) => {
    const body = admitMemberSchema.parse(await context.req.json());
    const member = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.admitMember({
          displayName: body.displayName,
          email: body.email,
          principal: context.get("principal"),
          role: body.role,
        })
      ),
    );
    return context.json({member}, 201);
  });

  app.post("/api/v1/members/:memberId/deactivate", async (context) => {
    const member = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.deactivateMember(
          context.get("principal"),
          context.req.param("memberId"),
        )
      ),
    );
    return context.json({member});
  });

  app.post("/api/v1/members/:memberId/reactivate", async (context) => {
    const member = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.reactivateMember(
          context.get("principal"),
          context.req.param("memberId"),
        )
      ),
    );
    return context.json({member});
  });

  app.get("/api/v1/invites", async (context) => {
    const invites = await runHttpApplicationEffect(
      context,
      dependencies,
      InvitationService.use((invitations) => invitations.list(context.get("principal"))),
    );
    return context.json({invites});
  });

  app.post("/api/v1/invites", boundedJsonBody, async (context) => {
    const body = createInviteSchema.parse(await context.req.json());
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      InvitationService.use((invitations) => invitations.create(body.kind === "person"
        ? {
          email: body.email,
          expiresIn: body.expiresIn,
          kind: body.kind,
          opens: body.opens,
          principal: context.get("principal"),
          role: body.role,
        }
        : {
          expiresIn: body.expiresIn,
          kind: body.kind,
          maxUses: body.maxUses,
          opens: body.opens,
          principal: context.get("principal"),
          role: body.role,
        })),
    );
    const origin = dependencies.trustedApplicationOrigin ?? new URL(context.req.url).origin;
    context.header("Cache-Control", "private, no-store");
    return context.json({invite: issued.invite, url: `${origin}/join#${issued.token}`}, 201);
  });

  app.post("/api/v1/invites/:inviteId/revoke", async (context) => {
    const invite = await runHttpApplicationEffect(
      context,
      dependencies,
      InvitationService.use((invitations) =>
        invitations.revoke(context.get("principal"), context.req.param("inviteId"))),
    );
    return context.json({invite});
  });

  app.get("/api/v1/api-keys", async (context) => {
    const apiKeys = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.listApiKeys(context.get("principal"))
      ),
    );
    return context.json({apiKeys: apiKeys.map(administeredApiKeyResponse)});
  });

  app.post("/api/v1/api-keys", boundedJsonBody, async (context) => {
    const body = issueApiKeySchema.parse(await context.req.json());
    const issueCommand = body.memberId === undefined
      ? {
        capabilities: body.capabilities,
        expiresAt: body.expiresAt,
        name: body.name,
        principal: context.get("principal"),
        projectIds: body.projectIds,
      }
      : {
        capabilities: body.capabilities,
        expiresAt: body.expiresAt,
        memberId: body.memberId,
        name: body.name,
        principal: context.get("principal"),
        projectIds: body.projectIds,
      };
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.issueApiKey(issueCommand)
      ),
    );
    return context.json(issued, 201);
  });

  app.post("/api/v1/api-keys/:keyId/revoke", async (context) => {
    const apiKey = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.revokeApiKey(
          context.get("principal"),
          context.req.param("keyId"),
        )
      ),
    );
    return context.json({apiKey});
  });

  app.post("/api/v1/api-keys/:keyId/rotate", async (context) => {
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      InstallationAccessService.use((access) =>
        access.rotateApiKey(
          context.get("principal"),
          context.req.param("keyId"),
        )
      ),
    );
    return context.json(issued, 201);
  });

  app.get("/api/v1/administration/public-links", async (context) => {
    const query = publicLinksPageQuerySchema.parse(context.req.query());
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      PublicLinkAdministrationService.use((administration) =>
        administration.listPublicLinks({
          cursor: decodePageCursor(query.cursor),
          limit: query.limit,
          principal: context.get("principal"),
        })
      ),
    );
    return context.json(publicLinkInventoryPageResponse(
      responseApplicationUrl(context, dependencies),
      page,
    ));
  });

  app.post(
    "/api/v1/administration/public-links/make-private",
    boundedJsonBody,
    async (context) => {
      const body = makePublicLinksPrivateSchema.parse(await context.req.json());
      const results = await runHttpApplicationEffect(
        context,
        dependencies,
        PublicLinkAdministrationService.use((administration) =>
          administration.makePrivate({
            items: body.items,
            principal: context.get("principal"),
          })
        ),
      );
      return context.json(publicLinkMutationResponse(results));
    },
  );

  app.post("/api/v1/agents", boundedJsonBody, async (context) => {
    const body = registerAgentSchema.parse(await context.req.json());
    const agent = await runHttpApplicationEffect(
      context,
      dependencies,
      AgentDispatchService.use((dispatches) =>
        dispatches.registerAgent({
          agentSessionId: body.agentSessionId ?? null,
          capabilities: body.capabilities ?? null,
          connectionKey: body.connectionKey ??
            derivedConnectionKey(
              context.get("principal").id,
              body.workingDirectory,
            ),
          displayName: body.displayName,
          kind: body.kind,
          principal: context.get("principal"),
          workingDirectory: body.workingDirectory,
        })
      ),
    );
    return context.json({
      agent: registeredAgentResponse(agent),
      protocolVersion: agentProtocolVersion,
    });
  });

  app.get("/api/v1/agents", async (context) => {
    const agents = await runHttpApplicationEffect(
      context,
      dependencies,
      AgentDispatchService.use((dispatches) =>
        dispatches.listAgents({principal: context.get("principal")})
      ),
    );
    return context.json({items: agents.map(connectedAgentResponse)});
  });

  app.post("/api/v1/agents/:agentId/disconnect", async (context) => {
    await runHttpApplicationEffect(
      context,
      dependencies,
      AgentDispatchService.use((dispatches) =>
        dispatches.disconnectAgent({
          agentId: context.req.param("agentId"),
          principal: context.get("principal"),
        })
      ),
    );
    return context.body(null, 204);
  });

  app.post(
    "/api/v1/agents/:agentId/activity",
    boundedJsonBody,
    async (context) => {
      const body = agentActivitySchema.parse(await context.req.json());
      await runHttpApplicationEffect(
        context,
        dependencies,
        AgentDispatchService.use((dispatches) =>
          dispatches.recordActivity({
            agentId: context.req.param("agentId"),
            dispatchId: body.dispatchId ?? null,
            principal: context.get("principal"),
            state: body.state,
          })
        ),
      );
      return context.body(null, 204);
    },
  );

  app.post("/api/v1/agents/:agentId/claims", async (context) => {
    const query = claimDispatchQuerySchema.parse(context.req.query());
    const agentId = context.req.param("agentId");
    const principal = context.get("principal");
    const dispatch = await claimWithinPollDeadline(
      // The poll request is the heartbeat: its first attempt bumps the
      // agent's lastSeenAt, while the bounded re-checks inside the same held
      // request stay pure reads until a dispatch is actually claimable.
      (bumpHeartbeat) =>
        runHttpApplicationEffect(
          context,
          dependencies,
          AgentDispatchService.use((dispatches) =>
            dispatches.claimDispatch({agentId, bumpHeartbeat, principal})
          ),
        ),
      Date.now() + Math.min(query.wait, maximumClaimWaitSeconds) * 1_000,
      context.req.raw.signal,
    );
    return dispatch === null
      ? context.body(null, 204)
      : context.json({dispatch: agentDispatchResponse(dispatch)});
  });

  app.post("/api/v1/agent-dispatches", boundedJsonBody, async (context) => {
    const body = createAgentDispatchSchema.parse(await context.req.json());
    const created = await runHttpApplicationEffect(
      context,
      dependencies,
      AgentDispatchService.use((dispatches) =>
        dispatches.createDispatch({
          agentId: body.agentId,
          idempotencyKey: requiredIdempotencyKey(
            context.req.header("idempotency-key"),
          ),
          note: body.note ?? null,
          principal: context.get("principal"),
          projectId: body.projectId ?? requestedProjectId(context),
          threadIds: body.threadIds,
        })
      ),
    );
    return context.json({
      dispatch: agentDispatchResponse(created.dispatch),
      replayed: created.replayed,
    }, 201);
  });

  app.get("/api/v1/agent-dispatches", async (context) => {
    const query = agentDispatchPageQuerySchema.parse(context.req.query());
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      AgentDispatchService.use((dispatches) =>
        dispatches.listDispatches({
          agentId: query.agentId ?? null,
          cursor: decodePageCursor(query.cursor),
          limit: query.limit,
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
          state: query.state ?? null,
        })
      ),
    );
    return context.json(agentDispatchPageResponse(page));
  });

  app.get("/api/v1/agent-dispatches/:dispatchId", async (context) => {
    const dispatch = await runHttpApplicationEffect(
      context,
      dependencies,
      AgentDispatchService.use((dispatches) =>
        dispatches.getDispatch({
          dispatchId: context.req.param("dispatchId"),
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        })
      ),
    );
    return context.json({dispatch: agentDispatchResponse(dispatch)});
  });

  app.get("/api/v1/activity", async (context) => {
    const query = activityQuerySchema.parse({
      ...context.req.query(),
      person: context.req.queries("person") ?? [],
      project: context.req.queries("project") ?? [],
      type: context.req.queries("type") ?? [],
    });
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      ActivityService.use((activity) =>
        activity.list(context.get("principal"), {
          actorIds: query.person,
          cursor: decodePageCursor(query.cursor),
          limit: query.limit,
          projectIds: query.project,
          search: query.q ?? null,
          segment: query.segment,
          types: query.type,
        })
      ),
    );
    return context.json({
      items: page.items,
      nextCursor: encodePageCursor(page.nextCursor),
    });
  });

  app.get("/api/v1/activity/facets", async (context) => {
    const query = activityFiltersSchema.parse({
      ...context.req.query(),
      person: context.req.queries("person") ?? [],
      project: context.req.queries("project") ?? [],
      type: context.req.queries("type") ?? [],
    });
    const facets = await runHttpApplicationEffect(
      context,
      dependencies,
      ActivityService.use((activity) =>
        activity.facets(context.get("principal"), {
          actorIds: query.person,
          projectIds: query.project,
          search: query.q ?? null,
          segment: query.segment,
          types: query.type,
        })
      ),
    );
    return context.json({
      matching: facets.matching,
      people: facets.people.map((person) => ({
        count: person.entryCount,
        id: person.principalId,
        kind: person.kind,
        name: person.displayName,
      })),
      total: facets.total,
    });
  });

  app.get("/api/v1/review-sets", async (context) => {
    context.header("Cache-Control", "private, no-store");
    return context.json(await runHttpApplicationEffect(context, dependencies,
      ReviewSetService.use((sets) => sets.list(context.get("principal")))));
  });
  app.get("/api/v1/review-sets/:id", async (context) => {
    const id = z.uuid().parse(context.req.param("id"));
    const revision = z.coerce.number().int().positive().optional().parse(context.req.query("revision"));
    context.header("Cache-Control", "private, no-store");
    return context.json(await runHttpApplicationEffect(context, dependencies,
      ReviewSetService.use((sets) => sets.read(context.get("principal"), id, revision))));
  });
  app.put("/api/v1/review-sets/:id", boundedJsonBody, async (context) => {
    const id = z.uuid().parse(context.req.param("id"));
    const change = reviewChange.parse(await context.req.json());
    context.header("Cache-Control", "private, no-store");
    return context.json(await runHttpApplicationEffect(context, dependencies,
      ReviewSetService.use((sets) => sets.save(context.get("principal"), id, change))));
  });

  app.get("/api/v1/library", async (context) => {
    const started = performance.now();
    const library = await runHttpApplicationEffect(
      context,
      dependencies,
      LibraryCatalogService.use((catalog) => catalog.read(context.get("principal"))),
    );
    // Server time lets delivery measurements separate assembly from transfer.
    context.header("Server-Timing", `library;dur=${(performance.now() - started).toFixed(1)}`);
    return context.json(library);
  });

  app.get("/api/v1/activity/summary", async (context) => {
    const projectIds = z.array(activityProjectFilterSchema).max(maximumActivityProjectFilters)
      .parse(context.req.queries("project") ?? []);
    const summary = await runHttpApplicationEffect(
      context,
      dependencies,
      ActivityService.use((activity) =>
        activity.summary(context.get("principal"), projectIds)
      ),
    );
    return context.json(summary);
  });

  app.post(
    "/api/v1/agent-dispatches/:dispatchId/delivered",
    boundedJsonBody,
    async (context) => {
      const body = await parseOptionalJsonBody(
        context,
        reportDispatchDeliveredSchema,
      );
      const dispatch = await runHttpApplicationEffect(
        context,
        dependencies,
        AgentDispatchService.use((dispatches) =>
          dispatches.reportDelivered({
            agentId: reportingAgentId(context, body.agentId),
            dispatchId: context.req.param("dispatchId"),
            principal: context.get("principal"),
          })
        ),
      );
      return context.json({dispatch: agentDispatchResponse(dispatch)});
    },
  );

  app.post(
    "/api/v1/agent-dispatches/:dispatchId/failed",
    boundedJsonBody,
    async (context) => {
      const body = reportDispatchFailedSchema.parse(await context.req.json());
      const dispatch = await runHttpApplicationEffect(
        context,
        dependencies,
        AgentDispatchService.use((dispatches) =>
          dispatches.reportFailed({
            agentId: reportingAgentId(context, body.agentId),
            dispatchId: context.req.param("dispatchId"),
            principal: context.get("principal"),
            reason: body.reason,
          })
        ),
      );
      return context.json({dispatch: agentDispatchResponse(dispatch)});
    },
  );

  app.post("/api/v1/agent-dispatches/:dispatchId/cancel", async (context) => {
    const dispatch = await runHttpApplicationEffect(
      context,
      dependencies,
      AgentDispatchService.use((dispatches) =>
        dispatches.cancelDispatch({
          dispatchId: context.req.param("dispatchId"),
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        })
      ),
    );
    return context.json({dispatch: agentDispatchResponse(dispatch)});
  });

  app.get("/api/v1/projects", async (context) => {
    const projects = await runHttpApplicationEffect(
      context,
      dependencies,
      ProjectManagementService.use((management) =>
        management.listProjects(context.get("principal"))
      ),
    );
    return context.json({projects});
  });

  app.post("/api/v1/projects", boundedJsonBody, async (context) => {
    const body = createProjectSchema.parse(await context.req.json());
    const project = await runHttpApplicationEffect(
      context,
      dependencies,
      ProjectManagementService.use((management) =>
        management.createProject({
          name: body.name,
          principal: context.get("principal"),
        })
      ),
    );
    return context.json({project}, 201);
  });

  app.get("/api/v1/projects/:projectId", async (context) => {
    const project = await runHttpApplicationEffect(
      context,
      dependencies,
      ProjectManagementService.use((management) =>
        management.getProject({
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        })
      ),
    );
    return context.json({project});
  });

  app.patch(
    "/api/v1/projects/:projectId",
    boundedJsonBody,
    async (context) => {
      const body = renameProjectSchema.parse(await context.req.json());
      const project = await runHttpApplicationEffect(
        context,
        dependencies,
        ProjectManagementService.use((management) =>
          management.renameProject({
            name: body.name,
            principal: context.get("principal"),
            projectId: projectIdSchema.parse(context.req.param("projectId")),
          })
        ),
      );
      return context.json({project});
    },
  );

  app.post("/api/v1/projects/:projectId/archive", async (context) => {
    const project = await runHttpApplicationEffect(
      context,
      dependencies,
      ProjectManagementService.use((management) =>
        management.archiveProject({
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        })
      ),
    );
    return context.json({project});
  });

  app.post("/api/v1/projects/:projectId/unarchive", async (context) => {
    const project = await runHttpApplicationEffect(
      context,
      dependencies,
      ProjectManagementService.use((management) =>
        management.unarchiveProject({
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        })
      ),
    );
    return context.json({project});
  });

  app.get("/api/v1/access-policy", async (context) => {
    const policy = await runHttpApplicationEffect(
      context,
      dependencies,
      AccessAdministrationService.use((administration) => administration.readPolicy(context.get("principal"))),
    );
    return context.json({policy});
  });

  app.put("/api/v1/access-policy", boundedJsonBody, async (context) => {
    const body = accessPolicyBodySchema.parse(await context.req.json());
    const written = await runHttpApplicationEffect(
      context,
      dependencies,
      AccessAdministrationService.use((administration) => administration.writePolicy({
        expectedRevision: body.expectedRevision,
        policy: body.policy,
        principal: context.get("principal"),
      })),
    );
    return context.json(written);
  });

  app.get("/api/v1/projects/:projectId/access", async (context) => {
    const read = await runHttpApplicationEffect(
      context,
      dependencies,
      AccessAdministrationService.use((administration) => administration.readProjectAccess({
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json(read);
  });

  app.patch("/api/v1/projects/:projectId/access", boundedJsonBody, async (context) => {
    const body = projectAccessBodySchema.parse(await context.req.json());
    const access = await runHttpApplicationEffect(
      context,
      dependencies,
      AccessAdministrationService.use((administration) => administration.changeProjectAccess({
        ...body,
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json({access});
  });

  app.get("/api/v1/projects/:projectId/access/effective", async (context) => {
    const query = accessSubjectQuerySchema.parse(context.req.query());
    const explained = await runHttpApplicationEffect(
      context,
      dependencies,
      AccessAdministrationService.use((administration) => administration.explain({
        artifactId: null,
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
        subjectMemberId: query.subject ?? null,
      })),
    );
    return context.json(explainedAccessResponse(explained));
  });

  app.get("/api/v1/projects/:projectId/artifacts/:artifactId/access", async (context) => {
    const query = accessSubjectQuerySchema.parse(context.req.query());
    const explained = await runHttpApplicationEffect(
      context,
      dependencies,
      AccessAdministrationService.use((administration) => administration.explain({
        artifactId: context.req.param("artifactId"),
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
        subjectMemberId: query.subject ?? null,
      })),
    );
    return context.json(explainedAccessResponse(explained));
  });

  for (const route of [
    "/api/v1/projects/:projectId/grants/:memberId",
    "/api/v1/projects/:projectId/artifacts/:artifactId/grants/:memberId",
  ] as const) {
    app.put(route, boundedJsonBody, async (context) => {
      const body = grantBodySchema.parse(await context.req.json());
      const grant = await runHttpApplicationEffect(
        context,
        dependencies,
        AccessAdministrationService.use((administration) => administration.putGrant({
          ...body,
          artifactId: context.req.param("artifactId") ?? null,
          memberId: context.req.param("memberId"),
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        })),
      );
      return context.json({grant});
    });

    app.delete(route, async (context) => {
      const query = grantRevisionQuerySchema.parse(context.req.query());
      await runHttpApplicationEffect(
        context,
        dependencies,
        AccessAdministrationService.use((administration) => administration.deleteGrant({
          artifactId: context.req.param("artifactId") ?? null,
          expectedRevision: query.expectedRevision,
          memberId: context.req.param("memberId"),
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        })),
      );
      return context.body(null, 204);
    });
  }

  app.get("/api/v1/members/:memberId/grants", async (context) => {
    const grants = await runHttpApplicationEffect(
      context,
      dependencies,
      AccessAdministrationService.use((administration) => administration.listMemberGrants({
        memberId: context.req.param("memberId"),
        principal: context.get("principal"),
      })),
    );
    return context.json({grants});
  });

  app.get("/api/v1/projects/:projectId/git-history", async (context) => {
    const projectGitHistory = await runHttpApplicationEffect(
      context,
      dependencies,
      ProjectGitHistoryService.use((service) => service.read({
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json({gitHistory: projectGitHistory});
  });

  app.post(
    "/api/v1/projects/:projectId/git-history/estimate",
    async (context) => {
      const estimate = await runHttpApplicationEffect(
        context,
        dependencies,
        ProjectGitHistoryService.use((service) => service.estimate({
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        })),
      );
      return context.json({estimate});
    },
  );

  app.put(
    "/api/v1/projects/:projectId/git-history",
    boundedJsonBody,
    async (context) => {
      const body = setProjectGitHistorySchema.parse(await context.req.json());
      const command = body.enabled
        ? {
          confirmEstimate: true as const,
          enabled: true as const,
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        }
        : {
          enabled: false as const,
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
        };
      const projectGitHistory = await runHttpApplicationEffect(
        context,
        dependencies,
        ProjectGitHistoryService.use((service) => service.set(command)),
      );
      return context.json({gitHistory: projectGitHistory});
    },
  );

  app.post(
    "/api/v1/projects/:projectId/artifacts/:artifactId/history/clone-token",
    boundedJsonBody,
    async (context) => {
      const body = issueGitCloneCredentialSchema.parse(
        await context.req.json().catch(() => ({})),
      );
      const clone = await runHttpApplicationEffect(
        context,
        dependencies,
        GitHistoryAccessService.use((service) => service.issueCloneCredential({
          artifactId: context.req.param("artifactId"),
          principal: context.get("principal"),
          projectId: projectIdSchema.parse(context.req.param("projectId")),
          ttlSeconds: body.ttlSeconds,
        })),
      );
      context.header("Cache-Control", "private, no-store");
      return context.json(clone, 201);
    },
  );

  app.post("/api/v1/artifacts", (context) => {
    context.header("Allow", "GET");
    return context.json({
      error: {
        code: errorCodes.methodNotAllowed,
        message: "Publish files through POST /api/v1/uploads and the server-issued upload plan.",
      },
    }, 405);
  });

  app.get("/api/v1/artifacts", async (context) => {
    const query = artifactPageQuerySchema.parse({
      ...context.req.query(),
      tags: context.req.queries("tag") ?? [],
    });
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      ArtifactManagementService.use((management) =>
        management.listArtifacts({
          comments: query.comments,
          cursor: decodePageCursor(query.cursor),
          limit: query.limit,
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
          search: query.search ?? null,
          sort: query.sort,
          tags: query.tags,
        })
      ),
    );
    return context.json(artifactPageResponse(
      responseApplicationUrl(context, dependencies),
      page,
    ));
  });

  app.get("/api/v1/artifacts/:artifactId", async (context) => {
    const read = await runHttpApplicationEffect(
      context,
      dependencies,
      Effect.gen(function*() {
        const management = yield* ArtifactManagementService;
        const details = yield* management.getArtifact({
          artifactId: context.req.param("artifactId"),
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        });
        // The binding observation is a lazy local-deployment decoration;
        // everywhere else the disabled service answers null and the read
        // shape stays exactly what it is today.
        const linked = yield* LinkedArtifactService;
        const binding = linkedArtifactsAvailable(dependencies)
          ? yield* linked.observeBinding({
            artifactId: details.artifact.id,
            principal: context.get("principal"),
            projectId: details.artifact.projectId,
          })
          : null;
        return {binding, details};
      }),
    );
    const requestUrl = responseApplicationUrl(context, dependencies);
    const response = artifactDetailsResponse(
      requestUrl,
      dependencies.contentDomain,
      read.details,
    );
    if (read.binding === null) return context.json(response);
    const live = liveLink(requestUrl, dependencies, read.details.artifact.id);
    return context.json({
      ...response,
      links: live === null ? response.links : {...response.links, live},
      sourceBinding: sourceBindingResponse(read.binding),
    });
  });

  app.get("/api/v1/artifacts/:artifactId/versions", async (context) => {
    const {filter} = versionListQuerySchema.parse(context.req.query());
    const versions = await runHttpApplicationEffect(
      context,
      dependencies,
      ArtifactManagementService.use((management) =>
        management.listVersions({
          artifactId: context.req.param("artifactId"),
          cursor: null,
          filter,
          limit: null,
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        })
      ),
    );
    const requestUrl = responseApplicationUrl(context, dependencies);
    if (!Array.isArray(versions)) {
      return context.json({error: "The version list response was not an array."}, 500);
    }
    return context.json({
      artifactId: context.req.param("artifactId"),
      versions: versions.map((version) => versionResponse(
        requestUrl,
        dependencies.contentDomain,
        version,
      )),
    });
  });

  app.get("/api/v1/artifacts/:artifactId/actions", async (context) => {
    const query = pageQuerySchema.parse(context.req.query());
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      ArtifactManagementService.use((management) =>
        management.listArtifactActions({
          artifactId: context.req.param("artifactId"),
          cursor: decodePageCursor(query.cursor),
          limit: query.limit,
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        })
      ),
    );
    return context.json(artifactActionPageResponse(page));
  });

  app.get(
    "/api/v1/artifacts/:artifactId/versions/:versionId",
    async (context) => {
      const saved = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.getVersion({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return context.json(artifactVersionResponse(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        saved,
      ));
    },
  );

  app.get(
    "/api/v1/artifacts/:artifactId/versions/:versionId/file",
    async (context) => {
      const query = versionFileQuerySchema.parse(context.req.query());
      const saved = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.getVersion({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return serveVersionFile(
        saved,
        query.path,
        context.req.method,
        context.req.raw.headers,
        dependencies,
      );
    },
  );

  app.get(
    "/api/v1/artifacts/:artifactId/versions/:versionId/views",
    async (context) => {
      const saved = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.getVersion({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return context.json(await versionDocuments.views(saved));
    },
  );

  app.get(
    "/api/v1/artifacts/:artifactId/versions/:versionId/provenance",
    async (context) => {
      const saved = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.getVersion({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return context.json(await versionDocuments.provenance(saved));
    },
  );

  app.on(
    ["GET", "HEAD"],
    "/api/v1/artifacts/:artifactId/versions/:versionId/archive",
    async (context) => {
      const details = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.getVersionDetails({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return serveVersionArchive(
        details,
        context.req.method,
        context.req.raw.headers,
        dependencies,
      );
    },
  );

  app.on(
    ["GET", "HEAD"],
    "/api/v1/artifacts/:artifactId/versions/:versionId/media",
    async (context) => {
      const query = versionFileQuerySchema.parse(context.req.query());
      const saved = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.getVersion({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return serveVersionMedia(
        saved,
        query.path,
        context.req.method,
        context.req.raw.headers,
        context.get("authenticationMethod"),
        dependencies,
      );
    },
  );

  app.get("/api/v1/artifacts/:artifactId/comparisons", async (context) => {
    const query = comparisonQuerySchema.parse(context.req.query());
    const comparison = await runHttpApplicationEffect(
      context,
      dependencies,
      CompareArtifactService.use((comparisons) =>
        comparisons.compareVersions({
          artifactId: context.req.param("artifactId"),
          fromVersionId: query.fromVersionId,
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
          toVersionId: query.toVersionId,
        })
      ),
    );
    return context.json(comparisonResponse(
      responseApplicationUrl(context, dependencies),
      dependencies.contentDomain,
      comparison,
    ));
  });

  app.get("/api/v1/artifacts/:artifactId/comments", async (context) => {
    const query = commentPageQuerySchema.parse(context.req.query());
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      ArtifactCommentService.use((comments) =>
        comments.listThreads(buildListThreadsCommand(context, query))
      ),
    );
    return context.json(commentThreadPageResponse(
      responseApplicationUrl(context, dependencies),
      page,
    ));
  });

  app.post(
    "/api/v1/artifacts/:artifactId/versions/:versionId/comments",
    boundedJsonBody,
    async (context) => {
      const body = createCommentThreadSchema.parse(await context.req.json());
      const created = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.createThread({
            anchor: body.anchor ?? null,
            artifactId: context.req.param("artifactId"),
            body: body.body,
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            path: body.path ?? null,
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return context.json({
        replayed: created.replayed,
        thread: commentThreadResponse(
          responseApplicationUrl(context, dependencies),
          created.thread,
        ),
      }, 201);
    },
  );

  app.get(
    "/api/v1/artifacts/:artifactId/comments/:threadId",
    async (context) => {
      const details = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.getThread({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            threadId: context.req.param("threadId"),
          })
        ),
      );
      return context.json(commentThreadDetailsResponse(
        responseApplicationUrl(context, dependencies),
        details,
      ));
    },
  );

  app.patch(
    "/api/v1/artifacts/:artifactId/comments/:threadId",
    boundedJsonBody,
    async (context) => {
      const body = updateCommentThreadSchema.parse(await context.req.json());
      const thread = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.updateThread(updateCommentThreadCommand(
            {
              artifactId: context.req.param("artifactId"),
              principal: context.get("principal"),
              projectId: requestedProjectId(context),
              threadId: context.req.param("threadId"),
            },
            body,
          ))
        ),
      );
      return context.json({
        thread: commentThreadResponse(
          responseApplicationUrl(context, dependencies),
          thread,
        ),
      });
    },
  );

  app.delete(
    "/api/v1/artifacts/:artifactId/comments/:threadId",
    async (context) => {
      await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.deleteThread({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            threadId: context.req.param("threadId"),
          })
        ),
      );
      return context.body(null, 204);
    },
  );

  app.post(
    "/api/v1/artifacts/:artifactId/comments/:threadId/replies",
    boundedJsonBody,
    async (context) => {
      const body = createCommentReplySchema.parse(await context.req.json());
      const created = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.createReply({
            artifactId: context.req.param("artifactId"),
            body: body.body,
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            threadId: context.req.param("threadId"),
          })
        ),
      );
      return context.json(
        {replayed: created.replayed, reply: created.reply},
        201,
      );
    },
  );

  app.patch(
    "/api/v1/artifacts/:artifactId/comments/:threadId/replies/:replyId",
    boundedJsonBody,
    async (context) => {
      const body = updateCommentReplySchema.parse(await context.req.json());
      const reply = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.updateReply({
            artifactId: context.req.param("artifactId"),
            body: body.body,
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            replyId: context.req.param("replyId"),
            threadId: context.req.param("threadId"),
          })
        ),
      );
      return context.json({reply});
    },
  );

  app.delete(
    "/api/v1/artifacts/:artifactId/comments/:threadId/replies/:replyId",
    async (context) => {
      await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.deleteReply({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            replyId: context.req.param("replyId"),
            threadId: context.req.param("threadId"),
          })
        ),
      );
      return context.body(null, 204);
    },
  );

  app.post(
    "/api/v1/projects/:projectId/artifacts/:artifactId/comments/clear",
    boundedJsonBody,
    async (context) => {
      const body = clearCommentThreadsSchema.parse(await context.req.json());
      const cleared = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactCommentService.use((comments) =>
          comments.clearThreads({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: context.req.param("projectId"),
            state: body.state,
            versionId: body.versionId ?? null,
          })
        ),
      );
      return context.json(cleared);
    },
  );

  app.post(
    "/api/v1/artifacts/:artifactId/restore",
    boundedJsonBody,
    async (context) => {
      const body = restoreVersionSchema.parse(await context.req.json());
      const state = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.restoreVersion({
            artifactId: context.req.param("artifactId"),
            expectedCurrentVersionId: body.expectedCurrentVersionId,
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: body.versionId,
          })
        ),
      );
      return context.json(artifactStateResponse(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        state,
      ));
    },
  );

  // CND-002/CND-004: only a person signed in directly can promote; the
  // application service refuses keys and agents before any write.
  app.post(
    "/api/v1/artifacts/:artifactId/versions/:versionId/promote",
    async (context) => {
      const state = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.promoteCandidate({
            artifactId: context.req.param("artifactId"),
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return context.json(artifactStateResponse(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        state,
      ));
    },
  );

  app.post(
    "/api/v1/artifacts/:artifactId/versions/:versionId/reject",
    boundedJsonBody,
    async (context) => {
      const body = await parseOptionalJsonBody(context, closeCandidateSchema);
      const state = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.closeCandidate({
            artifactId: context.req.param("artifactId"),
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            outcome: body.outcome,
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return context.json(artifactStateResponse(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        state,
      ));
    },
  );

  app.patch(
    "/api/v1/artifacts/:artifactId/access",
    boundedJsonBody,
    async (context) => {
      const body = changeAccessSchema.parse(await context.req.json());
      const state = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.changeAccess({
            accessSetting: body.accessSetting,
            artifactId: context.req.param("artifactId"),
            expectedCurrentVersionId: body.expectedCurrentVersionId,
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
          })
        ),
      );
      return context.json({
        ...artifactStateResponse(
          responseApplicationUrl(context, dependencies),
          dependencies.contentDomain,
          state,
        ),
        warning: body.accessSetting === accessSettings.accountRequired
          ? "New public requests are blocked. Copies already downloaded or cached outside Artifact Server cannot be recalled."
          : null,
      });
    },
  );

  app.patch(
    "/api/v1/artifacts/:artifactId/tags",
    boundedJsonBody,
    async (context) => {
      const body = changeTagsSchema.parse(await context.req.json());
      const state = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.changeTags({
            artifactId: context.req.param("artifactId"),
            expectedCurrentVersionId: body.expectedCurrentVersionId,
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            tags: body.tags,
          })
        ),
      );
      return context.json(artifactStateResponse(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        state,
      ));
    },
  );

  app.patch(
    "/api/v1/artifacts/:artifactId/name",
    boundedJsonBody,
    async (context) => {
      const body = renameArtifactSchema.parse(await context.req.json());
      const state = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.renameArtifact({
            artifactId: context.req.param("artifactId"),
            expectedCurrentVersionId: body.expectedCurrentVersionId,
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            expectedName: body.expectedName,
            name: body.name,
          })
        ),
      );
      const requestUrl = responseApplicationUrl(context, dependencies);
      const response = artifactStateResponse(requestUrl, dependencies.contentDomain, state);
      return context.json({...response, links: {...response.links,
        review: artifactReviewUrl(requestUrl, state.artifact.projectId, state.artifact.id, state.version.id),
      }});
    },
  );

  app.delete(
    "/api/v1/artifacts/:artifactId",
    boundedJsonBody,
    async (context) => {
      const body = deleteArtifactSchema.parse(await context.req.json());
      const deletion = await runHttpApplicationEffect(
        context,
        dependencies,
        ArtifactManagementService.use((management) =>
          management.deleteArtifact({
            artifactId: context.req.param("artifactId"),
            expectedCurrentVersionId: body.expectedCurrentVersionId,
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
          })
        ),
      );
      return context.json(deletionResponse(deletion));
    },
  );

  app.post("/api/v1/artifacts/:artifactId/versions", (context) => {
    context.header("Allow", "GET");
    return context.json({
      error: {
        code: errorCodes.methodNotAllowed,
        message: "Publish files through POST /api/v1/uploads and the server-issued upload plan.",
      },
    }, 405);
  });

  app.post("/api/v1/uploads", boundedUploadPlanBody, async (context) => {
    const body = createUploadSchema.parse(await context.req.json());
    const idempotencyKey = context.req.header("idempotency-key");
    const command: CreateStagedUploadCommand = idempotencyKey === undefined
      ? {
        entryPath: body.entryPath,
        files: body.files,
        principal: context.get("principal"),
        projectId: body.projectId ?? null,
        routingMode: body.routingMode,
      }
      : {
        entryPath: body.entryPath,
        files: body.files,
        idempotencyKey,
        principal: context.get("principal"),
        projectId: body.projectId ?? null,
        routingMode: body.routingMode,
      };
    const result = await runHttpApplicationEffect(
      context,
      dependencies,
      StagedUploadService.use((stagedUploads) => stagedUploads.createUpload(command)),
    );
    if (result.kind === "committed") {
      return context.json(
        {
          ...publishResponse(
            responseApplicationUrl(context, dependencies),
            dependencies.contentDomain,
            result.publication,
          ),
          status: "committed" as const,
        },
        200,
      );
    }
    const requestUrl = responseApplicationUrl(context, dependencies);
    const projectQuery = `?projectId=${encodeURIComponent(result.upload.projectId)}`;
    const fileQuery =
      `${projectQuery}&owner=${encodeURIComponent(result.upload.principalId)}`;
    return context.json({
      commitUrl: new URL(
        `/api/v1/uploads/${result.upload.id}/commit${projectQuery}`,
        requestUrl,
      ).toString(),
      expiresAt: result.upload.expiresAt,
      files: result.upload.files.map((file) => ({
        method: "PUT" as const,
        path: file.entry.path,
        size: file.entry.size,
        uploadUrl: new URL(
          `/api/v1/uploads/${result.upload.id}/files/${file.storageToken}${fileQuery}`,
          requestUrl,
        ).toString(),
        verified: file.uploadedAt !== null,
      })),
      manifestDigest: result.upload.manifest.digest,
      projectId: result.upload.projectId,
      status: result.resumed ? ("resumed" as const) : ("created" as const),
      uploadId: result.upload.id,
    }, 201);
  });

  app.put("/api/v1/uploads/:uploadId/files/:storageToken", async (context) => {
    const ownerId = context.req.query("owner");
    const projectId = requestedProjectId(context);
    if (ownerId === undefined || projectId === null) {
      return context.json({
        error: {
          code: errorCodes.invalidInput,
          message:
            "Use the upload URL as it was issued: its project and owner identify the staged upload.",
        },
      }, 400);
    }
    const body = context.req.raw.body ?? emptyByteStream();
    const file = await runHttpApplicationEffect(
      context,
      dependencies,
      StagedUploadService.use((stagedUploads) =>
        stagedUploads.uploadFile({
          body,
          ownerId,
          projectId,
          storageToken: context.req.param("storageToken"),
          uploadId: context.req.param("uploadId"),
        })
      ),
    );
    return context.json({
      path: file.entry.path,
      status: "verified" as const,
      uploadId: context.req.param("uploadId"),
    });
  });

  app.post("/api/v1/uploads/:uploadId/batch", async (context) => {
    // A batch carries no per-file capability token, so only the signed-in
    // owner may send one. The issued URL's owner query is ignored here: a
    // principal who copies another's URL must find no upload at all.
    const ownerId = context.get("principal").id;
    const projectId = requestedProjectId(context);
    if (projectId === null) {
      return context.json({
        error: {
          code: errorCodes.invalidInput,
          message:
            "Use the upload URL as it was issued: its project identifies the staged upload.",
        },
      }, 400);
    }
    const body = context.req.raw.body ?? emptyByteStream();
    const result = await runHttpApplicationEffect(
      context,
      dependencies,
      StagedUploadService.use((stagedUploads) =>
        stagedUploads.uploadBatch({
          body,
          ownerId,
          projectId,
          uploadId: context.req.param("uploadId"),
        })
      ),
    );
    return context.json({
      accepted: result.accepted,
      rejected: result.rejected,
      truncated: result.truncated,
      uploadId: context.req.param("uploadId"),
    });
  });

  app.post(
    "/api/v1/uploads/:uploadId/commit",
    boundedJsonBody,
    async (context) => {
      const body = commitUploadSchema.parse(await context.req.json());
      const result = await runHttpApplicationEffect(
        context,
        dependencies,
        StagedUploadService.use((stagedUploads) =>
          stagedUploads.commitUpload({
            idempotencyKey: requiredIdempotencyKey(
              context.req.header("idempotency-key"),
            ),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            target: body.target.kind === "new_version"
              ? {
                artifactId: body.target.artifactId,
                expectedCurrentVersionId: body.target.expectedCurrentVersionId,
                kind: "new_version",
                stage: body.target.stage === true,
              }
              : body.target,
            uploadId: context.req.param("uploadId"),
          })
        ),
      );
      return commitUploadResponse(
        context,
        dependencies,
        result,
      );
    },
  );

  app.post("/api/v1/artifacts/:artifactId/content-sessions", async (context) => {
    const destinationPath = requestedContentPath(context);
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      ContentAccessService.use((contentAccess) =>
        contentAccess.issueContentBootstrap({
          artifactId: context.req.param("artifactId"),
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
          target: {kind: "current"},
        })
      ),
    );
    return context.json({
      bootstrapUrl: contentBootstrapBrowserUrl(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        issued.contentToken,
        Redacted.value(issued.token),
        destinationPath,
      ),
      expiresAt: issued.expiresAt,
      versionId: issued.versionId,
    }, 201);
  });

  app.post(
    "/api/v1/artifacts/:artifactId/versions/:versionId/content-sessions",
    async (context) => {
      const destinationPath = requestedContentPath(context);
      const issued = await runHttpApplicationEffect(
        context,
        dependencies,
        ContentAccessService.use((contentAccess) =>
          contentAccess.issueContentBootstrap({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            target: {
              kind: "version",
              versionId: context.req.param("versionId"),
            },
          })
        ),
      );
      return context.json({
        bootstrapUrl: contentBootstrapBrowserUrl(
          responseApplicationUrl(context, dependencies),
          dependencies.contentDomain,
          issued.contentToken,
          Redacted.value(issued.token),
          destinationPath,
        ),
        expiresAt: issued.expiresAt,
        versionId: issued.versionId,
      }, 201);
    },
  );

  app.post(
    "/api/v1/artifacts/:artifactId/versions/:versionId/preview-leases",
    boundedJsonBody,
    async (context) => {
      const reuseToken = previewLeaseReuseToken(await requestBodyText(context), dependencies.contentDomain);
      const issued = await runHttpApplicationEffect(
        context,
        dependencies,
        ContentAccessService.use((contentAccess) =>
          contentAccess.issuePreviewLease({
            artifactId: context.req.param("artifactId"),
            principal: context.get("principal"),
            projectId: requestedProjectId(context),
            reuseToken,
            versionId: context.req.param("versionId"),
          })
        ),
      );
      return context.json({
        baseUrl: previewLeaseBrowserUrl(
          responseApplicationUrl(context, dependencies),
          dependencies.contentDomain,
          Redacted.value(issued.token),
        ),
        expiresAt: issued.expiresAt,
        versionId: issued.versionId,
      }, issued.reused ? 200 : 201);
    },
  );

  app.post("/api/v1/artifacts/link", boundedJsonBody, async (context) => {
    requireLinkedRequest(context, dependencies);
    const body = linkArtifactSchema.parse(await context.req.json());
    let linkCommand: Parameters<
      LinkedArtifactService["Service"]["linkArtifact"]
    >[0] = {
      idempotencyKey: requiredIdempotencyKey(
        context.req.header("idempotency-key"),
      ),
      path: body.path,
      principal: context.get("principal"),
      projectId: body.projectId ?? requestedProjectId(context),
    };
    if (body.name !== undefined) {
      linkCommand = {...linkCommand, name: body.name};
    }
    const linkedPublication = await runHttpApplicationEffect(
      context,
      dependencies,
      LinkedArtifactService.use((linked) => linked.linkArtifact(linkCommand)),
    );
    return context.json(
      linkedPublicationResponse(context, dependencies, linkedPublication),
      201,
    );
  });

  app.post("/api/v1/artifacts/:artifactId/capture", boundedJsonBody, async (context) => {
    requireLinkedRequest(context, dependencies);
    const body = captureArtifactSchema.parse(await context.req.json());
    const linkedPublication = await runHttpApplicationEffect(
      context,
      dependencies,
      LinkedArtifactService.use((linked) =>
        linked.captureArtifact({
          artifactId: context.req.param("artifactId"),
          expectedCurrentVersionId: body.expectedCurrentVersionId,
          idempotencyKey: requiredIdempotencyKey(
            context.req.header("idempotency-key"),
          ),
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        })
      ),
    );
    return context.json(
      linkedPublicationResponse(context, dependencies, linkedPublication),
      201,
    );
  });

  app.put("/api/v1/artifacts/:artifactId/source", boundedJsonBody, async (context) => {
    requireLinkedRequest(context, dependencies);
    const body = relinkArtifactSchema.parse(await context.req.json());
    const binding = await runHttpApplicationEffect(
      context,
      dependencies,
      LinkedArtifactService.use((linked) =>
        linked.relinkArtifact({
          artifactId: context.req.param("artifactId"),
          expectedSha256: body.expectedSha256,
          idempotencyKey: requiredIdempotencyKey(
            context.req.header("idempotency-key"),
          ),
          path: body.path,
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        })
      ),
    );
    return context.json({sourceBinding: sourceBindingResponse(binding)});
  });

  app.post("/api/v1/artifacts/:artifactId/live-sessions", async (context) => {
    requireLinkedRequest(context, dependencies);
    const issued = await runHttpApplicationEffect(
      context,
      dependencies,
      LinkedArtifactService.use((linked) =>
        linked.issueLiveBootstrap({
          artifactId: context.req.param("artifactId"),
          principal: context.get("principal"),
          projectId: requestedProjectId(context),
        })
      ),
    );
    return context.json({
      bootstrapUrl: contentBootstrapBrowserUrl(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        issued.contentToken,
        Redacted.value(issued.token),
      ),
      expiresAt: issued.expiresAt,
    }, 201);
  });

  // --- Share links and guest review (ADR 0033 part B) ---

  const guestLimiter = new GuestRateLimiter();
  const guestAdmissions = new GuestAdmissionLimiter();
  const shareLookupLimiter = new InviteRateLimiter(dependencies.inviteRateLimit);


  const shareLinkResponse = (context: Context<HttpEnvironment>, link: ShareLink) => ({
    ...link,
    url: new URL(`/s/${link.token}`, responseApplicationUrl(context, dependencies)).toString(),
  });

  /** The guest behind this request; writes also need same-origin and the guest CSRF token. */
  const authenticateGuest = async (context: Context<HttpEnvironment>) => {
    // Each link keeps its own cookies, so two links open in one browser never collide.
    const linkId = shareLinkIdSchema.safeParse(context.req.header("x-share-link"));
    if (!linkId.success) {
      throw new GuestSessionRequired({message: "Open the share link again to continue."});
    }
    const names = guestCookieNames(dependencies, linkId.data);
    const token = getCookie(context, names.session);
    if (token === undefined || token === "") {
      throw new GuestSessionRequired({message: "Open the share link again to continue."});
    }
    const authenticated = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.authenticate({sessionToken: token})),
    );
    if (authenticated.context.link.id !== linkId.data) {
      throw new GuestSessionRequired({message: "Open the share link again to continue."});
    }
    // The version the page shows; a moved latest link refuses work aimed at the old one.
    const viewing = viewingVersionSchema.safeParse(context.req.header("x-share-version"));
    const viewingVersionId = viewing.success ? viewing.data : null;
    if (isUnsafeMethod(context.req.method)) {
      requireApplicationOrigin(context, dependencies);
      const header = context.req.header("x-csrf-token");
      const cookie = getCookie(context, names.csrf);
      if (
        header === undefined || cookie === undefined || header !== cookie ||
        digestIdentitySecret(header) !== authenticated.csrfDigest
      ) {
        throw new AuthorizationDenied({message: "A valid guest CSRF token is required."});
      }
    }
    return {...authenticated, viewingVersionId};
  };

  const takeGuestSlot = (authenticated: {readonly context: {readonly link: {readonly id: string}}; readonly principal: Principal}) => {
    const decision = guestLimiter.take(authenticated.context.link.id, authenticated.principal.id);
    if (!decision.allowed) {
      throw new GuestRateLimited({
        message: "Too many comments through this link. Try again later.",
        retryAfterSeconds: decision.retryAfterSeconds,
      });
    }
  };

  app.post("/api/v1/share/sessions", boundedJsonBody, async (context) => {
    requireApplicationOrigin(context, dependencies);
    const body = shareSessionBodySchema.parse(await context.req.json());
    // Only unknown or ended tokens count toward the lookup limit, so a flood of bad
    // tokens slows bad tokens and never stops a valid link from opening.
    const refusedLookup = (): Response | null => {
      shareLookupLimiter.noteFailure();
      const wait = shareLookupLimiter.retryAfterSeconds();
      if (wait === null) return null;
      context.header("Retry-After", String(wait));
      return context.json({error: {code: errorCodes.rateLimited, message: "Too many link attempts. Try again shortly."}}, 429);
    };
    let started;
    try {
      started = await runHttpApplicationEffect(
        context,
        dependencies,
        GuestReviewService.use((guests) => guests.startSession({
          admissionWait: (linkId) => guestAdmissions.retryAfterSeconds(linkId),
          existingSession: (linkId) => {
            const names = guestCookieNames(dependencies, linkId);
            const sessionToken = getCookie(context, names.session);
            const csrfToken = getCookie(context, names.csrf);
            return sessionToken === undefined || csrfToken === undefined ? null : {csrfToken, sessionToken};
          },
          token: body.token,
        })),
      );
    } catch (failure) {
      if (failure instanceof ShareLinkNotFound) {
        const refused = refusedLookup();
        if (refused !== null) return refused;
      }
      throw failure;
    }
    if (!started.resumed) guestAdmissions.note(started.context.link.id);
    const names = guestCookieNames(dependencies, started.context.link.id);
    const secure = usesSecureApplicationCookies(dependencies);
    const expires = new Date(started.expiresAt);
    setCookie(context, names.session, started.sessionToken, {expires, httpOnly: true, path: "/", sameSite: "Lax", secure});
    setCookie(context, names.csrf, started.csrfToken, {expires, httpOnly: false, path: "/", sameSite: "Lax", secure});
    context.header("Cache-Control", "private, no-store");
    return context.json({context: started.context, csrfToken: started.csrfToken}, 201);
  });

  app.get("/api/v1/share/session", async (context) => {
    const authenticated = await authenticateGuest(context);
    context.header("Cache-Control", "private, no-store");
    return context.json({context: authenticated.context});
  });

  app.put("/api/v1/share/session/identity", boundedJsonBody, async (context) => {
    const authenticated = await authenticateGuest(context);
    const body = guestIdentityBodySchema.parse(await context.req.json());
    const updated = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.setIdentity({...body, principal: authenticated.principal})),
    );
    return context.json({context: updated});
  });

  app.post("/api/v1/share/preview-lease", async (context) => {
    const authenticated = await authenticateGuest(context);
    const lease = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.issuePreviewLease({principal: authenticated.principal})),
    );
    return context.json({
      baseUrl: previewLeaseBrowserUrl(
        responseApplicationUrl(context, dependencies),
        dependencies.contentDomain,
        Redacted.value(lease.token),
      ),
      expiresAt: lease.expiresAt,
      versionId: lease.versionId,
    }, 201);
  });

  // The page's designed views, so a guest can choose a scenario the page itself declares.
  app.get("/api/v1/share/views", async (context) => {
    const authenticated = await authenticateGuest(context);
    const saved = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.viewedVersion({
        principal: authenticated.principal,
        viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    context.header("Cache-Control", "private, no-store");
    return context.json(await versionDocuments.views(saved));
  });

  app.get("/api/v1/share/threads", async (context) => {
    const authenticated = await authenticateGuest(context);
    const query = guestThreadPageQuerySchema.parse(context.req.query());
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.listThreads({
        cursor: decodePageCursor(query.cursor),
        limit: query.limit,
        principal: authenticated.principal,
        viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    return context.json(commentThreadPageResponse(responseApplicationUrl(context, dependencies), page));
  });

  app.post("/api/v1/share/threads", boundedJsonBody, async (context) => {
    const authenticated = await authenticateGuest(context);
    const body = createCommentThreadSchema.parse(await context.req.json());
    takeGuestSlot(authenticated);
    const created = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.createThread({
        anchor: body.anchor ?? null,
        body: body.body,
        idempotencyKey: requiredIdempotencyKey(context.req.header("idempotency-key")),
        path: body.path ?? null,
        principal: authenticated.principal,
        viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    return context.json({
      replayed: created.replayed,
      thread: commentThreadResponse(responseApplicationUrl(context, dependencies), created.thread),
    }, 201);
  });

  app.get("/api/v1/share/threads/:threadId", async (context) => {
    const authenticated = await authenticateGuest(context);
    const details = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.getThread({
        principal: authenticated.principal,
        threadId: context.req.param("threadId"),
          viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    return context.json(commentThreadDetailsResponse(responseApplicationUrl(context, dependencies), details));
  });

  app.patch("/api/v1/share/threads/:threadId", boundedJsonBody, async (context) => {
    const authenticated = await authenticateGuest(context);
    const body = guestUpdateThreadSchema.parse(await context.req.json());
    const threadId = context.req.param("threadId");
    if (body.body !== undefined) takeGuestSlot(authenticated);
    const thread = await runHttpApplicationEffect(
      context,
      dependencies,
      body.state === undefined
        ? GuestReviewService.use((guests) => guests.updateThread({
          body: body.body ?? "",
          principal: authenticated.principal,
          threadId,
          viewingVersionId: authenticated.viewingVersionId,
        }))
        : GuestReviewService.use((guests) => guests.setThreadState({
          principal: authenticated.principal,
          state: body.state ?? "open",
          threadId,
          viewingVersionId: authenticated.viewingVersionId,
        })),
    );
    return context.json({thread: commentThreadResponse(responseApplicationUrl(context, dependencies), thread)});
  });

  for (const [action, state] of [["resolve", "resolved"], ["reopen", "open"]] as const) {
    app.post(`/api/v1/share/threads/:threadId/${action}`, async (context) => {
      const authenticated = await authenticateGuest(context);
      const thread = await runHttpApplicationEffect(
        context,
        dependencies,
        GuestReviewService.use((guests) => guests.setThreadState({
          principal: authenticated.principal,
          state,
          threadId: context.req.param("threadId"),
          viewingVersionId: authenticated.viewingVersionId,
        })),
      );
      return context.json({thread: commentThreadResponse(responseApplicationUrl(context, dependencies), thread)});
    });
  }

  app.delete("/api/v1/share/threads/:threadId", async (context) => {
    const authenticated = await authenticateGuest(context);
    await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.deleteThread({
        principal: authenticated.principal,
        threadId: context.req.param("threadId"),
          viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    return context.body(null, 204);
  });

  app.post("/api/v1/share/threads/:threadId/replies", boundedJsonBody, async (context) => {
    const authenticated = await authenticateGuest(context);
    const body = createCommentReplySchema.parse(await context.req.json());
    takeGuestSlot(authenticated);
    const created = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.createReply({
        body: body.body,
        idempotencyKey: requiredIdempotencyKey(context.req.header("idempotency-key")),
        principal: authenticated.principal,
        threadId: context.req.param("threadId"),
          viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    return context.json(created, 201);
  });

  app.patch("/api/v1/share/threads/:threadId/replies/:replyId", boundedJsonBody, async (context) => {
    const authenticated = await authenticateGuest(context);
    const body = updateCommentReplySchema.parse(await context.req.json());
    takeGuestSlot(authenticated);
    const reply = await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.updateReply({
        body: body.body,
        principal: authenticated.principal,
        replyId: context.req.param("replyId"),
        threadId: context.req.param("threadId"),
          viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    return context.json({reply});
  });

  app.delete("/api/v1/share/threads/:threadId/replies/:replyId", async (context) => {
    const authenticated = await authenticateGuest(context);
    await runHttpApplicationEffect(
      context,
      dependencies,
      GuestReviewService.use((guests) => guests.deleteReply({
        principal: authenticated.principal,
        replyId: context.req.param("replyId"),
        threadId: context.req.param("threadId"),
          viewingVersionId: authenticated.viewingVersionId,
      })),
    );
    return context.body(null, 204);
  });

  app.get("/api/v1/projects/:projectId/artifacts/:artifactId/share-links", async (context) => {
    const links = await runHttpApplicationEffect(
      context,
      dependencies,
      ShareLinkService.use((service) => service.listForArtifact({
        artifactId: context.req.param("artifactId"),
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json({links: links.map((link) => shareLinkResponse(context, link))});
  });

  app.post("/api/v1/projects/:projectId/artifacts/:artifactId/share-links", boundedJsonBody, async (context) => {
    const body = shareLinkBodySchema.parse(await context.req.json());
    const link = await runHttpApplicationEffect(
      context,
      dependencies,
      ShareLinkService.use((service) => service.create({
        ...body,
        artifactId: context.req.param("artifactId"),
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json({link: shareLinkResponse(context, link)}, 201);
  });

  app.patch("/api/v1/projects/:projectId/share-links/:linkId", boundedJsonBody, async (context) => {
    const body = shareLinkUpdateBodySchema.parse(await context.req.json());
    const link = await runHttpApplicationEffect(
      context,
      dependencies,
      ShareLinkService.use((service) => service.update({
        ...body,
        linkId: context.req.param("linkId"),
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json({link: shareLinkResponse(context, link)});
  });

  app.post("/api/v1/projects/:projectId/share-links/:linkId/rotate", boundedJsonBody, async (context) => {
    const body = shareLinkRotateBodySchema.parse(await context.req.json());
    const link = await runHttpApplicationEffect(
      context,
      dependencies,
      ShareLinkService.use((service) => service.rotate({
        expectedRevision: body.expectedRevision,
        linkId: context.req.param("linkId"),
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json({link: shareLinkResponse(context, link)});
  });

  app.delete("/api/v1/projects/:projectId/share-links/:linkId", async (context) => {
    const link = await runHttpApplicationEffect(
      context,
      dependencies,
      ShareLinkService.use((service) => service.revoke({
        linkId: context.req.param("linkId"),
        principal: context.get("principal"),
        projectId: projectIdSchema.parse(context.req.param("projectId")),
      })),
    );
    return context.json({link: shareLinkResponse(context, link)});
  });

  app.get("/api/v1/share-links", async (context) => {
    const query = shareLinkPageQuerySchema.parse(context.req.query());
    const page = await runHttpApplicationEffect(
      context,
      dependencies,
      ShareLinkService.use((service) => service.inventory({
        cursor: decodePageCursor(query.cursor),
        limit: query.limit,
        principal: context.get("principal"),
      })),
    );
    return context.json({
      items: page.items.map((link) => shareLinkResponse(context, link)),
      nextCursor: encodePageCursor(page.nextCursor),
    });
  });

  app.get("/artifacts/:artifactId", async (context) => {
    const current = await runHttpApplicationEffect(
      context,
      dependencies,
      ContentAccessService.use((contentAccess) =>
        contentAccess.resolvePublicArtifact(context.req.param("artifactId"))
      ),
    );
    const versionUrl = versionBrowserUrl(
      responseApplicationUrl(context, dependencies),
      dependencies.contentDomain,
      current.version.contentToken,
    );
    return context.redirect(versionUrl, 302);
  });

  app.notFound((context) =>
    context.json(
      {error: {code: "NOT_FOUND", message: "The requested route does not exist."}},
      404,
    ),
  );

  app.onError(async (error, context) => {
    if (isArtifactServerFailure(error)) {
      const response = httpFailure(error);
      if (response.status >= 500) {
        await logAdapterFailure(
          dependencies.applicationRuntime,
          context.get("requestId"),
          error._tag,
          "request",
          error,
        );
      } else if (error._tag === "UploadInterrupted") {
        await logUploadInterrupted(
          dependencies.applicationRuntime,
          context.get("requestId"),
          error.cause,
        );
      }
      const headers = new Headers();
      if (response.status === 401) {
        headers.set("Cache-Control", "private, no-store");
      }
      if (error._tag === "GuestRateLimited") {
        headers.set("Retry-After", String(error.retryAfterSeconds));
      }
      if (error._tag === "AuthenticationRequired") {
        headers.set(
          "WWW-Authenticate",
          apiBearerChallenge(context, dependencies),
        );
      }
      return Response.json(
        {
          error: "details" in response
            ? {code: response.code, details: response.details, message: response.message}
            : {code: response.code, message: response.message},
        },
        {
          headers,
          status: response.status,
        },
      );
    }
    if (error instanceof z.ZodError) {
      return context.json(
        {
          error: {
            code: errorCodes.invalidInput,
            message: "The request does not match the API contract.",
          },
        },
        422,
      );
    }
    if (error instanceof SyntaxError) {
      return context.json(
        {
          error: {
            code: errorCodes.invalidInput,
            message: "The request body is not valid JSON.",
          },
        },
        400,
      );
    }
    await logAdapterFailure(
      dependencies.applicationRuntime,
      context.get("requestId"),
      "UnhandledError",
      error.name,
      error,
    );
    return context.json(
      {error: {code: "INTERNAL_ERROR", message: "The server could not complete the request."}},
      500,
    );
  });

  return app;
}

const stagedFileUploadPath =
  /^\/api\/v1\/uploads\/[^/]+\/files\/[^/]+$/u;

function isStagedFileUpload(method: string, path: string): boolean {
  return method === "PUT" && stagedFileUploadPath.test(path);
}

function apiBearerChallenge(
  context: {readonly req: {readonly path: string}},
  dependencies: HttpAppDependencies,
): string {
  if (
    dependencies.apiOAuthResource === undefined
    || !context.req.path.startsWith("/api/")
  ) return "Bearer";
  const metadata = new URL(
    "/.well-known/oauth-protected-resource/api",
    dependencies.apiOAuthResource.resource,
  );
  return `Bearer resource_metadata="${metadata.toString()}" scope="artifactserver"`;
}

function setApplicationSessionCookies(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
  issued: IssuedApplicationSession,
): void {
  const cookieNames = applicationCookieNames(dependencies);
  const secure = usesSecureApplicationCookies(dependencies);
  const expires = new Date(issued.session.expiresAt);
  setCookie(context, cookieNames.session, issued.token, {
    expires,
    httpOnly: true,
    path: "/",
    sameSite: "Lax",
    secure,
  });
  setCookie(context, cookieNames.csrf, issued.csrfToken, {
    expires,
    httpOnly: false,
    path: "/",
    sameSite: "Lax",
    secure,
  });
}

function setLoginHandshakeCookie(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
  handshake: string,
): void {
  setCookie(context, applicationCookieNames(dependencies).handshake, handshake, {
    httpOnly: true,
    maxAge: loginHandshakeMaxAgeSeconds,
    path: "/",
    sameSite: "Lax",
    secure: usesSecureApplicationCookies(dependencies),
  });
}

function clearLoginHandshakeCookie(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
): void {
  deleteCookie(context, applicationCookieNames(dependencies).handshake, {
    path: "/",
    secure: usesSecureApplicationCookies(dependencies),
  });
}

function clearApplicationSessionCookies(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
): void {
  const cookieNames = applicationCookieNames(dependencies);
  const secure = usesSecureApplicationCookies(dependencies);
  deleteCookie(context, cookieNames.session, {path: "/", secure});
  deleteCookie(context, cookieNames.csrf, {path: "/", secure});
}

const guestApiPrefix = "/api/v1/share/";

const shareLinkIdSchema = z.string().regex(/^shl_[0-9a-f]{24}$/u);
const viewingVersionSchema = z.string().min(1).max(200);

/** The two cookies one link's guest session uses in a browser. */
interface GuestCookieNames {
  readonly csrf: string;
  readonly session: string;
}

/** One link's guest cookies; the id is validated and only ever names a cookie. */
function guestCookieNames(dependencies: HttpAppDependencies, linkId: string): GuestCookieNames {
  const prefix = usesSecureApplicationCookies(dependencies) ? "__Host-artifact_guest" : "artifact_guest";
  return {csrf: `${prefix}_csrf_${linkId}`, session: `${prefix}_${linkId}`};
}

function applicationCookieNames(
  dependencies: HttpAppDependencies,
): {
  readonly csrf: string;
  readonly handshake: string;
  readonly session: string;
} {
  return usesSecureApplicationCookies(dependencies)
    ? {
      csrf: secureApplicationCsrfCookie,
      handshake: secureLoginHandshakeCookie,
      session: secureApplicationSessionCookie,
    }
    : {
      csrf: applicationCsrfCookie,
      handshake: loginHandshakeCookie,
      session: applicationSessionCookie,
    };
}

function usesSecureApplicationCookies(
  dependencies: HttpAppDependencies,
): boolean {
  return dependencies.trustedApplicationOrigin !== null &&
    new URL(dependencies.trustedApplicationOrigin).protocol === "https:";
}

function responseApplicationUrl(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
): URL {
  const requestUrl = new URL(context.req.url);
  if (dependencies.trustedApplicationOrigin === null) return requestUrl;
  const trustedUrl = new URL(dependencies.trustedApplicationOrigin);
  const forwardedProtocol = context.req.header("x-forwarded-proto")
    ?.split(",")[0]?.trim();
  const forwardedHost = context.req.header("x-forwarded-host")
    ?.split(",")[0]?.trim() ?? context.req.header("host");
  // A request addressed to the trusted host came through the configured
  // origin. A proxy that forwards Host but omits X-Forwarded-Proto still gets
  // the trusted scheme; an explicit, different scheme does not. A request for
  // any other host (a listener reached directly, as Compose, a port-forward,
  // or a replica do) keeps its own URL.
  if (
    (forwardedProtocol === undefined || forwardedProtocol === "" ||
      `${forwardedProtocol}:` === trustedUrl.protocol) &&
    forwardedHost?.toLocaleLowerCase("en-US") ===
      trustedUrl.host.toLocaleLowerCase("en-US")
  ) {
    return trustedUrl;
  }
  return requestUrl;
}

/** Refuse a browser request that did not come from the application's own origin. */
function requireApplicationOrigin(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
): void {
  const requestUrl = new URL(context.req.url);
  const trustedOrigin = dependencies.trustedApplicationOrigin ?? requestUrl.origin;
  const origin = context.req.header("origin");
  const fetchSite = context.req.header("sec-fetch-site");
  const fetchMode = context.req.header("sec-fetch-mode");
  if (
    origin !== trustedOrigin || fetchSite !== "same-origin" ||
    (fetchMode !== "cors" && fetchMode !== "same-origin" && fetchMode !== "navigate")
  ) {
    throw new AuthorizationDenied({
      message: "Browser mutations must come from the Artifact Server application origin.",
    });
  }
}

function requireBrowserMutationSecurity(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
): void {
  requireApplicationOrigin(context, dependencies);

  const names = applicationCookieNames(dependencies);
  const headerToken = csrfTokenSchema.safeParse(context.req.header("x-csrf-token"));
  const cookieToken = csrfTokenSchema.safeParse(getCookie(context, names.csrf));
  const expectedDigest = context.get("sessionCsrfDigest");
  if (
    !headerToken.success || !cookieToken.success || expectedDigest === null ||
    headerToken.data !== cookieToken.data ||
    digestIdentitySecret(headerToken.data) !== expectedDigest
  ) {
    throw new AuthorizationDenied({
      message: "A valid browser CSRF token is required.",
    });
  }
}

function requireLocalOwnerExchangeBoundary(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
): void {
  const requestUrl = new URL(context.req.url);
  const proxyCredential = context.req.header(
    "x-artifact-server-development-proxy",
  );
  const configuredProxyCredential = dependencies.developmentProxyCredential;
  const validDevelopmentProxy = proxyCredential !== undefined
    && configuredProxyCredential !== undefined
    && identitySecretsEqual(
      proxyCredential,
      Redacted.value(configuredProxyCredential),
    );
  const hasForwardedIdentity = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
  ].some((name) => context.req.header(name) !== undefined);
  const fetchMode = context.req.header("sec-fetch-mode");
  if (
    !isLoopbackHostname(requestUrl.hostname)
    || context.req.header("origin") !== requestUrl.origin
    || context.req.header("sec-fetch-site") !== "same-origin"
    || (fetchMode !== "cors" && fetchMode !== "same-origin")
    || hasForwardedIdentity
    || (proxyCredential !== undefined && !validDevelopmentProxy)
  ) {
    throw new AuthorizationDenied({
      message: "Local-owner access is available only to the loopback application origin.",
    });
  }
}

function isUnsafeMethod(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

/** Effective access on the wire: a sorted permission list instead of a set. */
function explainedAccessResponse(explained: ExplainedAccess) {
  return {
    permissions: [...explained.permissions].toSorted(),
    sources: explained.sources,
    subject: explained.subject,
  };
}

function requestedProjectId(context: Context<HttpEnvironment>): string | null {
  const projectId = context.req.query("projectId");
  return projectId === undefined ? null : projectIdSchema.parse(projectId);
}

function requestedContentPath(
  context: Context<HttpEnvironment>,
): string | undefined {
  const requested = context.req.query("path");
  return requested === undefined
    ? undefined
    : parseManifestPath(z.string().min(1).max(1_024).parse(requested));
}

/** A server-side failure status recorded on the request span. */
class HttpServerFailureStatus extends Error {
  override readonly name = "HttpServerFailureStatus";

  constructor(status: number) {
    super(`HTTP ${status}`);
  }
}

/** Put the server request ID on the final response, whatever built it. */
function stampRequestId(
  context: Context<HttpEnvironment>,
  requestId: string,
): void {
  try {
    context.res.headers.set("X-Request-Id", requestId);
  } catch {
    // Fetched and redirect responses carry immutable headers.
    const response = new Response(context.res.body, context.res);
    response.headers.set("X-Request-Id", requestId);
    context.res = response;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function safeMatchedRoute(context: Context<HttpEnvironment>): string {
  const matched = routePath(context);
  return matched === "" || matched === "*" || matched === "/*"
    ? "unmatched"
    : matched;
}

function safeHttpMethod(method: string): string {
  switch (method) {
    case "CONNECT":
    case "DELETE":
    case "GET":
    case "HEAD":
    case "OPTIONS":
    case "PATCH":
    case "POST":
    case "PUT":
    case "TRACE":
      return method;
    default:
      return "OTHER";
  }
}

/**
 * Persist due last-active and last-used facts without holding the response.
 * Workers keep the flush alive with `waitUntil`; Node adapters have no
 * execution context, and the detached promise completes on its own.
 */
function recordPrincipalActivityAfterResponse(
  context: Context<HttpEnvironment>,
  dependencies: Pick<HttpAppDependencies, "applicationRuntime">,
): void {
  const flushed = runApplicationEffect(
    dependencies.applicationRuntime,
    PrincipalActivityService.use((activity) => activity.flush()),
  ).catch(() => {
    // The flush logs each failed write itself. A runtime disposed during
    // shutdown has nothing left to record.
  });
  let executionContext: {waitUntil(promise: Promise<unknown>): void} | null = null;
  try {
    executionContext = context.executionCtx;
  } catch {
    // Hono throws when the adapter supplied no execution context.
  }
  executionContext?.waitUntil(flushed);
}

function runHttpApplicationEffect<A, E>(
  context: Context<HttpEnvironment>,
  dependencies: Pick<HttpAppDependencies, "applicationRuntime">,
  effect: Effect.Effect<A, E, ApplicationServices>,
): Promise<A> {
  const matchedRoute = safeMatchedRoute(context);
  return runApplicationEffect(
    dependencies.applicationRuntime,
    effect,
    {
      parent: context.get("requestSpan"),
      requestId: context.get("requestId"),
      spanName: `${safeHttpMethod(context.req.method)} ${matchedRoute}`,
    },
  );
}

function requestWithRequestId(context: Context<HttpEnvironment>): Request {
  const headers = new Headers(context.req.raw.headers);
  headers.set("x-artifact-request-id", context.get("requestId"));
  return new Request(context.req.raw, {headers});
}

interface PublishResponse {
  readonly artifact: PublishedVersion["artifact"];
  readonly links: {
    readonly artifact: string;
    readonly review: string;
    readonly version: string;
  };
  readonly replayed: boolean;
  readonly version: PublishedVersion["version"];
}

function httpFailure(failure: ArtifactServerFailure) {
  return artifactServerFailureResponse(failure);
}

function logAdapterFailure(
  runtime: ApplicationRuntime,
  requestId: string,
  failureTag: string,
  operation: string,
  failure: Error,
): Promise<void> {
  return runApplicationEffect(
    runtime,
    Effect.logError("http.request.failed").pipe(
      Effect.annotateLogs({
        failure_cause: summarizeFailureCause(failure),
        failure_tag: failureTag,
        operation,
        request_id: requestId,
      }),
    ),
    {requestId, spanName: "http.request.failure"},
  );
}

/**
 * A request body that stopped early is the caller's to retry, not a server
 * fault, but its cause is what an operator needs to tell a client that went
 * away from a proxy or deadline that cut the connection.
 */
function logUploadInterrupted(
  runtime: ApplicationRuntime,
  requestId: string,
  cause: unknown,
): Promise<void> {
  return runApplicationEffect(
    runtime,
    Effect.logWarning("http.request.interrupted").pipe(
      Effect.annotateLogs({
        failure_cause: summarizeFailureCause(cause),
        failure_tag: "UploadInterrupted",
        request_id: requestId,
      }),
    ),
    {requestId, spanName: "http.request.interruption"},
  );
}

function publishResponse(
  requestUrl: URL,
  contentDomain: string,
  published: PublishedVersion,
): PublishResponse {
  const artifactUrl = artifactBrowserUrl(requestUrl, published.artifact.id);
  const reviewUrl = artifactReviewUrl(
    requestUrl,
    published.artifact.projectId,
    published.artifact.id,
    published.version.id,
  );
  const versionUrl = versionBrowserUrl(
    requestUrl,
    contentDomain,
    published.version.contentToken,
  );
  return {
    artifact: published.artifact,
    links: {
      artifact: artifactUrl,
      review: reviewUrl,
      version: versionUrl,
    },
    replayed: published.replayed,
    version: published.version,
  };
}

function commitUploadResponse(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
  result: CommitStagedUploadResult,
): Response {
  if (result.kind === "preparing") {
    return context.json(
      {
        installed: result.installed,
        status: "preparing",
        total: result.total,
      },
      202,
    );
  }
  return context.json(
    publishResponse(
      responseApplicationUrl(context, dependencies),
      dependencies.contentDomain,
      result.publication,
    ),
    result.publication.replayed ? 200 : 201,
  );
}

/**
 * Whether this composition serves linked artifacts at all. The capability
 * exists only on the local-owner runtime, which has no configured remote
 * application origin, and only when linked files were enabled at startup
 * (project/spec/local-workspace-spec.md sections 3 and 4.3). The decision
 * uses deployment configuration fixed by the composition root, never a
 * request header.
 */
function linkedArtifactsAvailable(dependencies: HttpAppDependencies): boolean {
  return dependencies.linkedArtifacts === true
    && dependencies.browserAccess.mode === browserAccessModes.localOwner
    && dependencies.trustedApplicationOrigin === null;
}

/**
 * Deployment gate for linked-artifact routes. The configured deployment
 * decides availability; the loopback request origin is an additional
 * requirement on top of it, never a substitute, because the Host header is
 * caller-controlled. The application service still enforces membership,
 * capability, and link-root policy for every operation.
 */
function requireLinkedRequest(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
): void {
  const hostname = new URL(context.req.url).hostname;
  if (!linkedArtifactsAvailable(dependencies) || !isLoopbackHostname(hostname)) {
    throw new CapabilityUnavailable({
      message: "Linked artifacts are not available on this deployment.",
    });
  }
}

function sourceBindingResponse(binding: SourceBindingRecord) {
  return {
    lastVerifiedAt: binding.lastVerifiedAt,
    path: binding.path,
    status: binding.freshness,
  };
}

function liveLink(
  requestUrl: URL,
  dependencies: HttpAppDependencies,
  artifactId: string,
): string | null {
  const token = liveContentToken(artifactId);
  if (token === null) return null;
  return versionBrowserUrl(requestUrl, dependencies.contentDomain, token);
}

function linkedPublicationResponse(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
  linkedPublication: LinkedPublication,
) {
  const requestUrl = responseApplicationUrl(context, dependencies);
  const response = publishResponse(
    requestUrl,
    dependencies.contentDomain,
    linkedPublication.published,
  );
  const live = liveLink(
    requestUrl,
    dependencies,
    linkedPublication.published.artifact.id,
  );
  return {
    ...response,
    links: live === null ? response.links : {...response.links, live},
    sourceBinding: sourceBindingResponse(linkedPublication.binding),
  };
}

function artifactDetailsResponse(
  requestUrl: URL,
  contentDomain: string,
  details: ArtifactDetails,
) {
  return {
    artifact: details.artifact,
    current: artifactVersionResponse(requestUrl, contentDomain, details.current),
    links: {
      artifact: artifactBrowserUrl(requestUrl, details.artifact.id),
      management: new URL(
        `/api/v1/artifacts/${details.artifact.id}`,
        requestUrl,
      ).toString(),
    },
  };
}

function artifactPageResponse(
  requestUrl: URL,
  page: ArtifactPage,
) {
  return {
    artifacts: page.items.map(({commentCount, versionCount, ...artifact}) => ({
      artifact,
      commentCount,
      links: {
        artifact: artifactBrowserUrl(requestUrl, artifact.id),
        management: new URL(
          `/api/v1/artifacts/${artifact.id}`,
          requestUrl,
        ).toString(),
      },
      versionCount,
    })),
    nextCursor: encodePageCursor(page.nextCursor),
  };
}

/** A listed member with its admission facts in wire shape. */
function administeredMemberResponse(member: ListedMember) {
  const {admittedByName, ...record} = member;
  return {
    ...record,
    admittedAt: member.createdAt,
    admittedBy: admittedByName === null ? null : {name: admittedByName},
  };
}

/** A listed key with who revoked it in wire shape. */
function administeredApiKeyResponse(key: AdministeredApiKey) {
  const {revokedByName, ...record} = key;
  return {
    ...record,
    revokedBy: revokedByName === null ? null : {name: revokedByName},
  };
}

function publicLinkInventoryPageResponse(
  requestUrl: URL,
  page: PublicLinkInventoryPage,
) {
  return {
    nextCursor: encodePageCursor(page.nextCursor),
    publicLinks: page.items.map((item) => ({
      artifact: item.artifact,
      currentVersion: item.currentVersion,
      links: {
        public: artifactBrowserUrl(requestUrl, item.artifact.id),
      },
      madePublicAt: item.madePublicAt,
      madePublicBy: item.madePublicByName === null ? null : {name: item.madePublicByName},
      project: item.project,
    })),
  };
}

function publicLinkMutationResponse(
  results: readonly MakePublicLinkPrivateResult[],
) {
  const projected = results.map((result) => {
    if (result.status === "made_private") {
      return {
        artifactId: result.item.artifactId,
        currentVersionId: result.state.artifact.currentVersionId,
        projectId: result.item.projectId,
        replayed: result.replayed,
        status: result.status,
      };
    }
    const error = artifactServerFailureResponse(result.failure);
    return {
      artifactId: result.item.artifactId,
      error: {code: error.code, message: error.message},
      expectedCurrentVersionId: result.item.expectedCurrentVersionId,
      projectId: result.item.projectId,
      retry: result.failure._tag === "ArtifactMutationConflict"
        ? "refresh_current_version" as const
        : error.status >= 500
        ? "same_command" as const
        : "not_retryable" as const,
      status: result.status,
    };
  });
  const succeeded = projected.filter((result) =>
    result.status === "made_private"
  ).length;
  return {
    results: projected,
    summary: {
      failed: projected.length - succeeded,
      requested: projected.length,
      succeeded,
    },
    warning: "New public requests are blocked for successful items. Copies already downloaded or cached outside Artifact Server cannot be recalled.",
  };
}

function registeredAgentResponse(agent: RegisteredAgentRecord) {
  return {
    agentSessionId: agent.agentSessionId,
    capabilities: agent.capabilities,
    connectionKey: agent.connectionKey,
    createdAt: agent.createdAt,
    displayName: agent.displayName,
    id: agent.id,
    kind: agent.kind,
    lastSeenAt: agent.lastSeenAt,
    principalId: agent.principalId,
    workingDirectory: agent.workingDirectory,
  };
}

function connectedAgentResponse(entry: ConnectedRegisteredAgent) {
  return {
    ...registeredAgentResponse(entry.agent),
    activeDispatchId: entry.activeDispatchId,
    activity: entry.activity,
    beacon: entry.beacon,
    connected: entry.connected,
    lastActivityAt: entry.lastActivityAt,
  };
}

function agentDispatchPageResponse(page: AgentDispatchPage) {
  return {
    items: page.items.map(agentDispatchResponse),
    nextCursor: encodePageCursor(page.nextCursor),
  };
}

function agentDispatchResponse(dispatch: AgentDispatchRecord) {
  return {
    addressedAt: dispatch.addressedAt,
    agentDisplayName: dispatch.agentDisplayName,
    agentId: dispatch.agentId,
    canceledAt: dispatch.canceledAt,
    claimedAt: dispatch.claimedAt,
    createdAt: dispatch.createdAt,
    deliveredAt: dispatch.deliveredAt,
    failedAt: dispatch.failedAt,
    failureReason: dispatch.failureReason,
    id: dispatch.id,
    idempotencyKey: dispatch.idempotencyKey,
    leaseExpiresAt: dispatch.leaseExpiresAt,
    note: dispatch.note,
    projectId: dispatch.projectId,
    sender: dispatch.sender,
    state: dispatch.state,
    threadIds: dispatch.threadIds,
    updatedAt: dispatch.updatedAt,
  };
}

/**
 * A registration without a connection key still needs a stable upsert
 * identity, so the server derives one from the registering principal and the
 * working directory: the same agent process reclaims the same row, and the
 * dispatches already queued for it, after a restart.
 */
function derivedConnectionKey(
  principalId: string,
  workingDirectory: string,
): string {
  return digestIdentitySecret(`${principalId}\u0000${workingDirectory}`);
}

/**
 * A report names the reporting agent so a report from a non-holder can be
 * refused: one principal may run several agents at once. The id travels in
 * the request body, or in the query string for clients that post only a
 * failure reason.
 */
function reportingAgentId(
  context: Context<HttpEnvironment>,
  declaredInBody: string | undefined,
): string {
  return agentIdSchema.parse(declaredInBody ?? context.req.query("agentId"));
}

/** Parse a request body that clients are allowed to omit entirely. */
async function parseOptionalJsonBody<Body>(
  context: Context<HttpEnvironment>,
  schema: z.ZodType<Body>,
): Promise<Body> {
  const raw = await context.req.text();
  return schema.parse(raw.trim() === "" ? {} : JSON.parse(raw));
}

/**
 * Hold one claim poll open until its deadline, re-checking the single-shot
 * service claim on a bounded interval and stopping early when the polling
 * agent goes away. Answering before the deadline is conformant, so the poll
 * never outlives the transport cap. Only the first attempt carries the
 * heartbeat: one held request is one liveness bump, and the re-checks after
 * it write nothing while the mailbox stays empty.
 */
async function claimWithinPollDeadline(
  attemptClaim: (bumpHeartbeat: boolean) => Promise<AgentDispatchRecord | null>,
  deadlineMilliseconds: number,
  signal: AbortSignal,
  bumpHeartbeat = true,
): Promise<AgentDispatchRecord | null> {
  const dispatch = await attemptClaim(bumpHeartbeat);
  if (dispatch !== null) return dispatch;
  const remainingMilliseconds = deadlineMilliseconds - Date.now();
  if (remainingMilliseconds <= 0 || signal.aborted) return null;
  await delayMilliseconds(
    Math.min(remainingMilliseconds, claimRecheckIntervalMilliseconds),
  );
  return claimWithinPollDeadline(
    attemptClaim,
    deadlineMilliseconds,
    signal,
    false,
  );
}

/** Wait out one bounded claim-poll re-check interval. */
function delayMilliseconds(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function commentThreadPageResponse(requestUrl: URL, page: CommentThreadPage) {
  return {
    items: page.items.map((thread) =>
      commentThreadResponse(requestUrl, thread)
    ),
    nextCursor: encodePageCursor(page.nextCursor),
    revision: page.revision,
  };
}

function commentThreadDetailsResponse(
  requestUrl: URL,
  details: CommentThreadDetails,
) {
  return {
    replies: details.replies,
    thread: commentThreadResponse(requestUrl, details.thread),
  };
}

function commentThreadResponse(requestUrl: URL, thread: CommentThreadRecord) {
  return {
    anchor: thread.anchor,
    artifactId: thread.artifactId,
    author: thread.author,
    body: thread.body,
    createdAt: thread.createdAt,
    id: thread.id,
    links: {
      self: new URL(
        `/api/v1/artifacts/${thread.artifactId}/comments/${thread.id}`,
        requestUrl,
      ).toString(),
      version: new URL(
        `/api/v1/artifacts/${thread.artifactId}/versions/${thread.versionId}`,
        requestUrl,
      ).toString(),
    },
    path: thread.path,
    projectId: thread.projectId,
    replyCount: thread.replyCount,
    resolvedAt: thread.resolvedAt,
    resolvedBy: thread.resolvedBy,
    state: thread.state,
    updatedAt: thread.updatedAt,
    versionId: thread.versionId,
  };
}

function buildListThreadsCommand(
  context: Context<HttpEnvironment>,
  query: z.infer<typeof commentPageQuerySchema>,
): ListCommentThreadsCommand {
  const artifactId = context.req.param("artifactId");
  if (artifactId === undefined) {
    throw new ArtifactNotFound({message: "The artifact does not exist."});
  }
  const base = {
    artifactId,
    cursor: decodePageCursor(query.cursor),
    dispatched: query.dispatched,
    limit: query.limit,
    principal: context.get("principal"),
    projectId: requestedProjectId(context),
    since: query.since ?? null,
    state: query.state ?? null,
    versionId: query.versionId ?? null,
  };
  return query.revision === undefined
    ? base
    : {...base, revision: query.revision};
}

interface CommentThreadUpdate {
  anchor?: unknown;
  artifactId: string;
  body?: string;
  principal: Principal;
  projectId: string | null;
  state?: CommentThreadState;
  threadId: string;
}

function updateCommentThreadCommand(
  target: ReadCommentThreadCommand,
  changes: z.infer<typeof updateCommentThreadSchema>,
): UpdateCommentThreadCommand {
  const command: CommentThreadUpdate = {
    artifactId: target.artifactId,
    principal: target.principal,
    projectId: target.projectId,
    threadId: target.threadId,
  };
  if (changes.anchor !== undefined) command.anchor = changes.anchor;
  if (changes.body !== undefined) command.body = changes.body;
  if (changes.state !== undefined) command.state = changes.state;
  return command;
}

function artifactActionPageResponse(page: ArtifactActionPage) {
  return {
    actions: page.items,
    nextCursor: encodePageCursor(page.nextCursor),
  };
}

function deletionResponse(deletion: ArtifactDeletion) {
  return {
    artifact: deletion.artifact,
    replayed: deletion.replayed,
    retainedVersionCount: deletion.retainedVersionCount,
  };
}

function decodePageCursor(token: string | undefined): PageCursor | null {
  if (token === undefined) return null;
  const parsedToken = pageCursorTokenSchema.safeParse(token);
  if (!parsedToken.success) return invalidPageCursor();
  try {
    const decoded = JSON.parse(
      Buffer.from(parsedToken.data, "base64url").toString("utf8"),
    );
    const cursor = pageCursorSchema.safeParse(decoded);
    if (cursor.success) {
      const {createdAt, id, rank} = cursor.data;
      return rank === undefined ? {createdAt, id} : {createdAt, id, rank};
    }
  } catch {
    return invalidPageCursor();
  }
  return invalidPageCursor();
}

function encodePageCursor(cursor: PageCursor | null): string | null {
  return cursor === null
    ? null
    : Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function invalidPageCursor(): never {
  throw new InvalidPagination({
    message: "The page cursor is invalid or no longer supported.",
  });
}

function artifactVersionResponse(
  requestUrl: URL,
  contentDomain: string,
  saved: ArtifactVersion,
) {
  return {
    manifest: {
      digest: saved.manifest.digest,
      entries: saved.manifest.entries,
      entryPath: saved.manifest.entryPath,
      routingMode: saved.manifest.routingMode,
    },
    ...versionResponse(requestUrl, contentDomain, saved.version),
  };
}

function versionResponse(
  requestUrl: URL,
  contentDomain: string,
  version: VersionRecord,
) {
  return {
    links: {
      review: artifactReviewUrl(
        requestUrl,
        version.projectId,
        version.artifactId,
        version.id,
      ),
      version: versionBrowserUrl(
        requestUrl,
        contentDomain,
        version.contentToken,
      ),
    },
    version,
  };
}

function artifactStateResponse(
  requestUrl: URL,
  contentDomain: string,
  state: ArtifactState,
) {
  return {
    artifact: state.artifact,
    links: {
      artifact: artifactBrowserUrl(requestUrl, state.artifact.id),
      version: versionBrowserUrl(
        requestUrl,
        contentDomain,
        state.version.contentToken,
      ),
    },
    replayed: state.replayed,
    version: state.version,
  };
}

function comparisonResponse(
  requestUrl: URL,
  contentDomain: string,
  comparison: ArtifactComparison,
) {
  return {
    ...comparison,
    changed: comparison.changed.map((change) => ({
      ...change,
      links: {
        after: versionFileBrowserUrl(
          requestUrl,
          contentDomain,
          comparison.to.contentToken,
          change.after.path,
        ),
        before: versionFileBrowserUrl(
          requestUrl,
          contentDomain,
          comparison.from.contentToken,
          change.before.path,
        ),
      },
    })),
    links: {
      from: versionBrowserUrl(
        requestUrl,
        contentDomain,
        comparison.from.contentToken,
      ),
      to: versionBrowserUrl(
        requestUrl,
        contentDomain,
        comparison.to.contentToken,
      ),
    },
  };
}

/**
 * Serve one live-origin read: the linked source's current bytes for an
 * authorized local member, or the last captured version's bytes when the
 * source is unavailable. Live responses are never cached; the immutable
 * caching story belongs exclusively to version-scoped origins.
 */
async function serveLiveContent(
  context: Context<HttpEnvironment>,
  liveToken: string,
  cookieHeader: string | undefined,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const method = context.req.method;
  if (method !== "GET" && method !== "HEAD") {
    return Response.json(
      {error: {code: errorCodes.methodNotAllowed, message: "Only GET and HEAD are supported."}},
      {status: 405, headers: {Allow: "GET, HEAD"}},
    );
  }
  const grant: LiveReadGrant = await runHttpApplicationEffect(
    context,
    dependencies,
    LinkedArtifactService.use((linked) =>
      linked.authorizeLiveRead({
        liveToken,
        sessionToken: contentSessionToken(cookieHeader, new URL(context.req.url)),
      })
    ),
  );
  if (grant.kind === "captured") {
    const headers = liveContentHeaders(
      grant.entry.mediaType,
      grant.entry.size,
      grant.freshness,
      grant.entry.disposition,
    );
    if (method === "HEAD") return new Response(null, {headers, status: 200});
    const blob = await dependencies.blobs.open(grant.entry.sha256);
    if (blob.size !== grant.entry.size) {
      await blob.body.cancel();
      assertBlobSize(blob.size, grant.entry.size, grant.entry.sha256);
    }
    return new Response(blob.body, {headers, status: 200});
  }
  const headers = liveContentHeaders(
    grant.mediaType,
    grant.source.size,
    grant.freshness,
    "inline",
  );
  if (method === "HEAD") {
    await grant.source.close();
    return new Response(null, {headers, status: 200});
  }
  return new Response(grant.source.stream(), {headers, status: 200});
}

function liveContentHeaders(
  mediaType: string,
  size: number,
  freshness: string,
  disposition: string,
): Headers {
  return new Headers({
    "Artifact-Source-Freshness": freshness,
    "Cache-Control": "private, no-store",
    "Content-Disposition": disposition,
    "Content-Length": String(size),
    "Content-Type": mediaType,
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  });
}

async function serveVersionContent(
  context: Context<HttpEnvironment>,
  requestUrl: URL,
  contentToken: string,
  cookieHeader: string | undefined,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const method = context.req.method;
  if (method !== "GET" && method !== "HEAD") {
    return Response.json(
      {error: {code: errorCodes.methodNotAllowed, message: "Only GET and HEAD are supported."}},
      {status: 405, headers: {Allow: "GET, HEAD"}},
    );
  }

  const requestedPath = manifestPathFromUrl(requestUrl.pathname);
  if (requestedPath === null) {
    return versionNotFoundResponse();
  }
  const content = await runHttpApplicationEffect(
    context,
    dependencies,
    ContentAccessService.use((contentAccess) =>
      contentAccess.authorizeVersionContent({
        contentToken,
        fallback: permitsSpaEntryFallback(context.req.raw.headers)
          ? "entry"
          : "none",
        path: requestedPath,
        sessionToken: contentSessionToken(cookieHeader, requestUrl),
      })
    ),
  );
  if (content === null) {
    return versionNotFoundResponse();
  }
  // A nested entry served at the root would resolve its relative files against
  // the origin root, so the root names the entry's own location instead. This
  // runs after authorization, so a private entry path is never revealed.
  if (requestedPath === "" && content.entry.path.includes("/")) {
    return nestedEntryRedirect(content.entry.path, requestUrl.search);
  }
  const publiclyCacheable = content.accessSetting === accessSettings.publicLink &&
    content.isCurrent;
  return serveStoredVersionContent(
    context,
    content,
    publiclyCacheable,
    null,
    dependencies,
  );
}

/**
 * Redirects a version origin's root to its nested entry. Each manifest segment
 * is percent-encoded, so the location is always a same-origin path that opens
 * exactly the entry file, and the request's query string is kept.
 */
function nestedEntryRedirect(entryPath: string, search: string): Response {
  const location = `/${entryPath.split("/").map(encodeURIComponent).join("/")}${search}`;
  return new Response(null, {
    headers: {
      "Cache-Control": "private, no-store",
      Location: location,
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
    status: 302,
  });
}

async function servePreviewLeaseContent(
  context: Context<HttpEnvironment>,
  requestUrl: URL,
  leaseToken: string,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const response = await previewLeaseResponse(context, requestUrl, leaseToken, dependencies);
  // Only successful reads may be stored; an error must never be replayed from cache.
  if (!cacheablePreviewLeaseStatuses.has(response.status)) {
    response.headers.set("Cache-Control", "private, no-store");
  }
  return response;
}

async function previewLeaseResponse(
  context: Context<HttpEnvironment>,
  requestUrl: URL,
  leaseToken: string,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const method = context.req.method;
  if (method !== "GET" && method !== "HEAD") {
    return Response.json(
      {error: {code: errorCodes.methodNotAllowed, message: "Only GET and HEAD are supported."}},
      {status: 405, headers: {Allow: "GET, HEAD"}},
    );
  }
  const requestedPath = manifestPathFromUrl(requestUrl.pathname);
  if (requestedPath === null) return versionNotFoundResponse();
  const authorized = await runHttpApplicationEffect(
    context,
    dependencies,
    ContentAccessService.use((contentAccess) =>
      contentAccess.authorizePreviewContent({
        fallback: permitsSpaEntryFallback(context.req.raw.headers)
          ? "entry"
          : "none",
        path: requestedPath,
        token: Redacted.make(leaseToken, {label: "preview-lease-token"}),
      })
    ),
  );
  if (authorized === null) return versionNotFoundResponse();
  return serveStoredVersionContent(
    context,
    authorized.content,
    false,
    previewLeaseCacheControl(authorized.freshSeconds),
    dependencies,
  );
}

async function serveStoredVersionContent(
  context: Context<HttpEnvironment>,
  content: VersionContent,
  publiclyCacheable: boolean,
  previewLeaseCacheControlValue: string | null,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const headers = contentHeaders(
    content.entry,
    content.entry.size,
    publiclyCacheable,
  );
  if (previewLeaseCacheControlValue !== null) {
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cache-Control", previewLeaseCacheControlValue);
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    headers.set("Referrer-Policy", "no-referrer");
  }

  const strongEtag = `"${content.entry.sha256}"`;
  const variants = dependencies.contentVariants;
  const eligible = variants !== undefined
    && isVariantEligible(content.entry.mediaType, content.entry.size);
  if (eligible) appendAcceptEncodingVary(headers);
  const ifNoneMatch = context.req.header("if-none-match");
  if (etagMatches(ifNoneMatch, strongEtag)) {
    headers.delete("Content-Length");
    // Echo the validator the client holds; a 304 never relabels a cached copy's coding.
    const heldTags = new Set((ifNoneMatch ?? "").split(",").map((tag) => tag.trim()));
    if (heldTags.has(`W/${strongEtag}`) && !heldTags.has(strongEtag)) {
      headers.set("ETag", `W/${strongEtag}`);
    }
    return new Response(null, {headers, status: 304});
  }

  if (eligible && context.req.header("range") === undefined) {
    const variant = await openStoredVariant(context, content.entry, variants, dependencies.blobs);
    if (variant !== null) {
      headers.set("Content-Encoding", "br");
      headers.set("Content-Length", String(variant.size));
      headers.delete("Accept-Ranges");
      headers.set("ETag", `W/${strongEtag}`);
      return new Response(variant.body, {headers, status: 200});
    }
  }

  const rangeDecision = ifRangeAllowsPartialResponse(
    context.req.header("if-range"),
    strongEtag,
  )
    ? decideByteRange(context.req.header("range"), content.entry.size)
    : {kind: "full"} as const;
  if (rangeDecision.kind === "unsatisfiable") {
    headers.delete("Content-Length");
    headers.set("Content-Range", `bytes */${content.entry.size}`);
    return new Response(null, {headers, status: 416});
  }

  if (context.req.method === "HEAD") {
    const blob = await dependencies.blobs.inspect(content.entry.sha256);
    assertBlobSize(blob.size, content.entry.size, content.entry.sha256);
    if (rangeDecision.kind === "partial") {
      applyPartialContentHeaders(headers, rangeDecision.range, content.entry.size);
    }
    return new Response(null, {
      headers,
      status: rangeDecision.kind === "partial" ? 206 : 200,
    });
  }

  if (rangeDecision.kind === "partial") {
    const blob = await dependencies.blobs.openRange(
      content.entry.sha256,
      rangeDecision.range,
    );
    if (blob.size !== content.entry.size) {
      await blob.body.cancel();
      assertBlobSize(blob.size, content.entry.size, content.entry.sha256);
    }
    applyPartialContentHeaders(headers, rangeDecision.range, content.entry.size);
    return new Response(blob.body, {headers, status: 206});
  }

  const blob = await dependencies.blobs.open(content.entry.sha256);
  if (blob.size !== content.entry.size) {
    await blob.body.cancel();
    assertBlobSize(blob.size, content.entry.size, content.entry.sha256);
  }
  return new Response(blob.body, {
    headers,
    status: 200,
  });
}

interface StoredVariantBody {
  /** Null for HEAD: the size was verified without reading the body. */
  readonly body: ReadableStream<Uint8Array> | null;
  readonly size: number;
}

/**
 * Opens the stored Brotli variant for one eligible entry, or returns null so
 * the caller serves identity. A miss queues a build; an unusable variant is
 * reported for rebuilding. Nothing here fails the request.
 */
async function openStoredVariant(
  context: Context<HttpEnvironment>,
  entry: ManifestEntry,
  variants: ContentVariantDelivery,
  blobs: BlobStore,
): Promise<StoredVariantBody | null> {
  const span = context.get("requestSpan");
  if (negotiateContentCoding(context.req.header("accept-encoding") ?? null) !== "br") {
    span.attribute("content.variant", "ineligible");
    return null;
  }
  let mapping: ContentVariantMapping | null;
  try {
    mapping = await variants.find(entry.sha256);
  } catch (error) {
    variants.reportLookupFailure(error instanceof Error ? error.message : String(error));
    span.attribute("content.variant", "error");
    return null;
  }
  if (mapping === null) {
    variants.schedule(entry.sha256, entry.size);
    span.attribute("content.variant", "miss");
    return null;
  }
  try {
    if (context.req.method === "HEAD") {
      const stored = await blobs.inspect(mapping.variantSha256);
      if (stored.size !== mapping.variantSize) throw new Error("The stored variant has the wrong size.");
      span.attribute("content.variant", "hit");
      return {body: null, size: stored.size};
    }
    const opened = await blobs.open(mapping.variantSha256);
    if (opened.size !== mapping.variantSize) {
      await opened.body.cancel();
      throw new Error("The stored variant has the wrong size.");
    }
    span.attribute("content.variant", "hit");
    return {body: opened.body, size: opened.size};
  } catch {
    variants.reportUnusable(mapping);
    span.attribute("content.variant", "error");
    return null;
  }
}

async function serveVersionFile(
  saved: ArtifactVersion,
  path: string,
  method: string,
  requestHeaders: Headers,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const entry = saved.manifest.entries.find(
    (candidate) => candidate.path === path,
  );
  if (entry === undefined) {
    throw new VersionNotFound({
      message: "The version file does not exist.",
    });
  }
  return serveImmutableVersionEntry(
    entry,
    method,
    requestHeaders,
    versionFileHeaders(entry),
    dependencies,
  );
}

async function serveVersionMedia(
  saved: ArtifactVersion,
  path: string,
  method: string,
  requestHeaders: Headers,
  authenticationMethod: "bearer" | "session",
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const entry = saved.manifest.entries.find(
    (candidate) => candidate.path === path,
  );
  if (entry === undefined) {
    throw new VersionNotFound({
      message: "The version file does not exist.",
    });
  }
  const mediaKind = previewMediaKind(entry.mediaType);
  if (mediaKind === null) {
    return mediaPreviewFailure(
      errorCodes.mediaPreviewTypeUnsupported,
      "This manifest entry is not an image or video preview.",
      415,
    );
  }
  if (!permitsMediaPreviewRequest(
    method,
    requestHeaders,
    authenticationMethod,
    mediaKind,
  )) {
    return mediaPreviewFailure(
      errorCodes.mediaPreviewContextRequired,
      "Media previews require a same-origin application subresource request.",
      403,
    );
  }
  return serveImmutableVersionEntry(
    entry,
    method,
    requestHeaders,
    versionMediaHeaders(entry),
    dependencies,
  );
}

async function serveImmutableVersionEntry(
  entry: ManifestEntry,
  method: string,
  requestHeaders: Headers,
  headers: Headers,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const strongEtag = `"${entry.sha256}"`;
  if (
    etagMatches(requestHeaders.get("if-none-match") ?? undefined, strongEtag)
  ) {
    headers.delete("Content-Length");
    return new Response(null, {headers, status: 304});
  }
  const rangeDecision = ifRangeAllowsPartialResponse(
    requestHeaders.get("if-range") ?? undefined,
    strongEtag,
  )
    ? decideByteRange(requestHeaders.get("range") ?? undefined, entry.size)
    : {kind: "full"} as const;
  if (rangeDecision.kind === "unsatisfiable") {
    headers.delete("Content-Length");
    headers.set("Content-Range", `bytes */${entry.size}`);
    return new Response(null, {headers, status: 416});
  }
  // Hono answers HEAD through the GET handler, so a body stream opened here is
  // discarded without being cancelled and leaks its blob handle.
  if (method === "HEAD") {
    const inspected = await dependencies.blobs.inspect(entry.sha256);
    assertBlobSize(inspected.size, entry.size, entry.sha256);
    if (rangeDecision.kind === "partial") {
      applyPartialContentHeaders(headers, rangeDecision.range, entry.size);
    }
    return new Response(null, {
      headers,
      status: rangeDecision.kind === "partial" ? 206 : 200,
    });
  }
  if (rangeDecision.kind === "partial") {
    const blob = await dependencies.blobs.openRange(
      entry.sha256,
      rangeDecision.range,
    );
    if (blob.size !== entry.size) {
      await blob.body.cancel();
      assertBlobSize(blob.size, entry.size, entry.sha256);
    }
    applyPartialContentHeaders(headers, rangeDecision.range, entry.size);
    return new Response(blob.body, {headers, status: 206});
  }
  const blob = await dependencies.blobs.open(entry.sha256);
  if (blob.size !== entry.size) {
    await blob.body.cancel();
    assertBlobSize(blob.size, entry.size, entry.sha256);
  }
  return new Response(blob.body, {headers, status: 200});
}

function permitsMediaPreviewRequest(
  method: string,
  headers: Headers,
  authenticationMethod: "bearer" | "session",
  mediaKind: "image" | "video",
): boolean {
  if (
    authenticationMethod !== "session" ||
    headers.get("sec-fetch-site") !== "same-origin"
  ) {
    return false;
  }
  const destination = headers.get("sec-fetch-dest");
  const mode = headers.get("sec-fetch-mode");
  if (method === "GET") {
    return destination === mediaKind && mode === "no-cors";
  }
  return method === "HEAD" && destination === "empty" &&
    (mode === "cors" || mode === "same-origin" || mode === "no-cors");
}

function previewMediaKind(mediaType: string): "image" | "video" | null {
  const essence = mediaType.split(";", 1)[0]?.trim().toLowerCase();
  if (essence?.startsWith("image/") === true) return "image";
  if (essence?.startsWith("video/") === true) return "video";
  return null;
}

function mediaPreviewFailure(
  code: typeof errorCodes.mediaPreviewContextRequired |
    typeof errorCodes.mediaPreviewTypeUnsupported,
  message: string,
  status: 403 | 415,
): Response {
  return Response.json({error: {code, message}}, {status});
}

function versionFileHeaders(entry: ManifestEntry): Headers {
  const filename = entry.path.split("/").at(-1) ?? "artifact-file";
  return new Headers({
    "Accept-Ranges": "bytes",
    // The route names one immutable version, so the bytes never change for
    // this URL; `private` keeps the authenticated response in browser caches
    // only.
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Disposition": attachmentContentDisposition(filename),
    "Content-Length": String(entry.size),
    "Content-Type": "application/octet-stream",
    ETag: `"${entry.sha256}"`,
    "X-Content-Type-Options": "nosniff",
  });
}

function serveVersionArchive(
  details: ArtifactVersionDetails,
  method: string,
  requestHeaders: Headers,
  dependencies: HttpAppDependencies,
): Response {
  const strongEtag = `"archive-${details.saved.manifest.digest}"`;
  const filename = versionArchiveFilename(
    details.artifact.name,
    details.saved.version.number,
  );
  const headers = new Headers({
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Disposition": attachmentContentDisposition(filename),
    "Content-Type": "application/zip",
    ETag: strongEtag,
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  });
  if (etagMatches(requestHeaders.get("if-none-match") ?? undefined, strongEtag)) {
    return new Response(null, {headers, status: 304});
  }
  const archive = createVersionArchive(details.saved, dependencies.blobs);
  headers.set("Content-Length", archive.byteLength.toString());
  if (method === "HEAD") return new Response(null, {headers, status: 200});
  return new Response(archive.body, {headers, status: 200});
}

function versionMediaHeaders(entry: ManifestEntry): Headers {
  const filename = entry.path.split("/").at(-1) ?? "artifact-media";
  return new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeDispositionFilename(filename)}`,
    "Content-Length": String(entry.size),
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Content-Type": entry.mediaType,
    "Cross-Origin-Resource-Policy": "same-origin",
    ETag: `"${entry.sha256}"`,
    Vary: "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site",
    "X-Content-Type-Options": "nosniff",
  });
}

function encodeDispositionFilename(filename: string): string {
  return encodeURIComponent(filename.toWellFormed()).replace(
    /[!'()*]/gu,
    (character) => `%${character.codePointAt(0)?.toString(16).toUpperCase() ?? ""}`,
  );
}

function etagMatches(value: string | undefined, strongEtag: string): boolean {
  if (value === undefined) return false;
  return value.split(",").some((candidate) => {
    const tag = candidate.trim();
    return tag === "*" || tag === strongEtag || tag === `W/${strongEtag}`;
  });
}

function contentHeaders(
  entry: ManifestEntry,
  size: number,
  publiclyCacheable: boolean,
): Headers {
  return new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": publiclyCacheable
      ? "public, no-cache, must-revalidate"
      : "private, no-store",
    "Content-Disposition": entry.disposition,
    "Content-Length": String(size),
    "Content-Type": entry.mediaType,
    ETag: `"${entry.sha256}"`,
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  });
}

function applyPartialContentHeaders(
  headers: Headers,
  range: {readonly endInclusive: number; readonly length: number; readonly start: number},
  totalSize: number,
): void {
  headers.set("Content-Length", String(range.length));
  headers.set(
    "Content-Range",
    `bytes ${range.start}-${range.endInclusive}/${totalSize}`,
  );
}

function assertBlobSize(actual: number, expected: number, digest: string): void {
  if (actual !== expected) {
    throw new Error(
      `Stored blob ${digest} is ${actual} bytes but its manifest records ${expected}.`,
    );
  }
}

function versionNotFoundResponse(): Response {
  return Response.json(
    {error: {code: errorCodes.versionNotFound, message: "The version file does not exist."}},
    {status: 404},
  );
}

function requiredIdempotencyKey(header: string | undefined): string {
  return z.string().min(16).max(200).parse(header);
}

async function exchangeContentBootstrap(
  context: Context<HttpEnvironment>,
  requestUrl: URL,
  contentToken: string,
  dependencies: HttpAppDependencies,
): Promise<Response> {
  const method = context.req.method;
  if (method !== "GET") {
    return Response.json(
      {error: {code: errorCodes.methodNotAllowed, message: "Only GET is supported."}},
      {status: 405, headers: {Allow: "GET"}},
    );
  }
  const destinationPath = contentBootstrapDestination(requestUrl.pathname);
  if (destinationPath === null) {
    throw new ContentBootstrapRejected({
      message: "The private-content bootstrap destination is invalid.",
    });
  }
  const parsed = contentSessionTokenSchema.safeParse(
    requestUrl.searchParams.get(contentBootstrapQueryParameter),
  );
  if (!parsed.success) {
    throw new ContentBootstrapRejected({
      message: "The private-content bootstrap is invalid or no longer available.",
    });
  }
  const issued = await runHttpApplicationEffect(
    context,
    dependencies,
    ContentAccessService.use((contentAccess) =>
      contentAccess.exchangeContentBootstrap({
        contentToken,
        token: Redacted.make(parsed.data, {label: "content-bootstrap-token"}),
      })
    ),
  );
  return new Response(contentSessionExchangeHtml(destinationPath), {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "Set-Cookie": contentSessionCookie(
        Redacted.value(issued.token),
        issued.expiresAt,
        usesSecureContentCookie(requestUrl),
      ),
    },
    status: 200,
  });
}

function contentSessionExchangeHtml(destinationPath: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    '<meta charset="utf-8">',
    `<meta http-equiv="refresh" content="0;url=${destinationPath}">`,
    "<title>Opening artifact</title>",
    `<p><a href="${destinationPath}">Continue to artifact</a></p>`,
    "</html>",
  ].join("");
}

function contentBootstrapDestination(pathname: string): string | null {
  const manifestPath = manifestPathFromUrl(pathname);
  if (manifestPath === null) return null;
  return manifestPath === ""
    ? "/"
    : `/${manifestPath.split("/").map(encodeURIComponent).join("/")}`;
}

function contentSessionCookie(
  token: string,
  expiresAt: string,
  secure: boolean,
): string {
  const name = secure
    ? contentSessionCookieName
    : loopbackContentSessionCookieName;
  const secureAttribute = secure ? "; Secure" : "";
  return `${name}=${token}; Path=/; Expires=${new Date(expiresAt).toUTCString()}; HttpOnly${secureAttribute}; SameSite=Strict`;
}

function usesSecureContentCookie(requestUrl: URL): boolean {
  return !(
    requestUrl.protocol === "http:"
    && (
      requestUrl.hostname === "localhost"
      || requestUrl.hostname.endsWith(".localhost")
    )
  );
}

/**
 * Read the content-session cookie for one content-origin request. On a secure
 * origin only the `__Host-` cookie counts: a sibling subdomain can plant the
 * unprefixed name, but never a `__Host-` cookie. The unprefixed loopback name
 * is accepted only where the secure cookie cannot be set. An invalid value is
 * skipped rather than ending the search, so a planted malformed cookie cannot
 * shadow the genuine one.
 */
function contentSessionToken(
  cookieHeader: string | undefined,
  requestUrl: URL,
): Redacted.Redacted | null {
  if (cookieHeader === undefined) return null;
  const acceptedName = usesSecureContentCookie(requestUrl)
    ? contentSessionCookieName
    : loopbackContentSessionCookieName;
  for (const pair of cookieHeader.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() !== acceptedName) continue;
    const parsed = contentSessionTokenSchema.safeParse(
      pair.slice(separator + 1).trim(),
    );
    if (parsed.success) {
      return Redacted.make(parsed.data, {label: "content-session-token"});
    }
  }
  return null;
}

function emptyByteStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

/** An optional earlier lease the Review client asks the server to confirm for reuse. */
const previewLeaseRequestSchema = z.object({reuse: z.string().max(2_048).optional()});

async function requestBodyText(context: Context<HttpEnvironment>): Promise<string> {
  return context.req.raw.body === null ? "" : context.req.text();
}

/** The lease token in an earlier lease base URL, or null; nothing malformed is an error. */
function previewLeaseReuseToken(body: string, contentDomain: string): Redacted.Redacted | null {
  if (body === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = previewLeaseRequestSchema.safeParse(value);
  const reuse = parsed.success ? parsed.data.reuse : undefined;
  if (reuse === undefined || !URL.canParse(reuse)) return null;
  const token = tokenFromContentHost(new URL(reuse).hostname, contentDomain);
  return token !== null && isPreviewLeaseToken(token)
    ? Redacted.make(token, {label: "preview-lease-token"})
    : null;
}

function tokenFromContentHost(
  hostname: string,
  contentDomain: string,
): string | null {
  const suffix = `.${contentDomain.toLocaleLowerCase("en-US")}`;
  const normalizedHostname = hostname.toLocaleLowerCase("en-US");
  if (!normalizedHostname.endsWith(suffix)) return null;
  const candidate = normalizedHostname.slice(0, -suffix.length);
  const parsed = contentTokenSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * True for a host equal to or under the content domain that is neither an
 * exact content-token host nor the application host. Such a host is artifact
 * territory with no artifact behind it, so it answers 404 rather than reaching
 * application routes. In local mode the content domain is `localhost`; the
 * bare loopback name stays the application host while every `*.localhost`
 * label that is not a content token is refused.
 */
function isUntrustedContentDomainHost(
  hostname: string,
  contentDomain: string,
  applicationHostname: string | null,
): boolean {
  const host = withoutTrailingDot(hostname.toLocaleLowerCase("en-US"));
  const domain = withoutTrailingDot(contentDomain.toLocaleLowerCase("en-US"));
  if (host !== domain && !host.endsWith(`.${domain}`)) return false;
  const application = applicationHostname === null
    ? "localhost"
    : withoutTrailingDot(applicationHostname.toLocaleLowerCase("en-US"));
  return host !== application;
}

function withoutTrailingDot(hostname: string): string {
  return hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
}

function isContentBootstrapRequest(requestUrl: URL): boolean {
  return requestUrl.searchParams.has(contentBootstrapQueryParameter);
}

/**
 * The review frame renders one artifact version inside an opaque-origin
 * `srcdoc` sandbox, which inherits this policy. Relative resources resolve
 * through an exact-version content host, so the policy permits network access
 * only to configured content hosts. The frame still cannot reach the trusted
 * application origin.
 *
 * `'unsafe-inline'` stays: the inherited policy must run the artifact's own
 * inline scripts and styles plus the injected fragment-navigation script, and
 * a nonce would disable `'unsafe-inline'` for them. The frame's own bundle is
 * covered by `'self'`. `base-uri` admits only content hosts because the frame
 * injects a `<base href>` at the exact-version host into the sandbox document.
 */
function reviewFrameContentSecurityPolicy(contentDomain: string): string {
  const contentSources = contentDomain === "localhost"
    ? "http://*.localhost:* https://*.localhost"
    : `https://*.${contentDomain}`;
  return [
    "default-src 'none'",
    `base-uri ${contentSources}`,
    "object-src 'none'",
    `script-src 'self' 'unsafe-inline' ${contentSources}`,
    `style-src 'self' 'unsafe-inline' ${contentSources}`,
    // Preserve the viewer's existing support for authored remote images,
    // fonts, and media. The lease host is still the only remote script,
    // stylesheet, and fetch source, so artifact code cannot send lease-scoped
    // data to arbitrary origins.
    "img-src 'self' * data: blob:",
    "font-src * data:",
    "media-src * data: blob:",
    `connect-src ${contentSources}`,
    // An artifact can embed its own pages. They load from the content host and
    // inherit the sandbox, so they stay opaque-origin documents.
    `frame-src ${contentSources}`,
    "frame-ancestors 'self'",
  ].join("; ");
}

function applicationContentSecurityPolicy(contentDomain: string): string {
  const contentFrames = contentDomain === "localhost"
    ? "http://*.localhost:*"
    : `https://*.${contentDomain}`;
  return [
    "default-src 'self'",
    "base-uri 'none'",
    "connect-src 'self'",
    "font-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `frame-src 'self' ${contentFrames}`,
    "img-src 'self' data:",
    "object-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
  ].join("; ");
}

type WebAssetKind = "application-shell" | "review-frame" | "static-asset";

async function serveWebAsset(
  context: Context<HttpEnvironment>,
  dependencies: HttpAppDependencies,
  assetPath: string,
  kind: WebAssetKind,
): Promise<Response> {
  if (dependencies.webAssets === undefined) return context.notFound();
  const method = context.req.method === "HEAD" ? "HEAD" : "GET";
  const asset = await dependencies.webAssets.fetch(assetPath, method);
  if (asset === null || !asset.ok) return context.notFound();
  const headers = new Headers({
    "Cache-Control": kind === "static-asset"
      ? "public, max-age=31536000, immutable"
      : "no-cache, must-revalidate",
    "Content-Security-Policy": kind === "review-frame"
      ? reviewFrameContentSecurityPolicy(dependencies.contentDomain)
      : applicationContentSecurityPolicy(dependencies.contentDomain),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  copyAssetHeader(asset.headers, headers, "ETag");
  const assetEtag = headers.get("ETag");
  if (
    assetEtag !== null
    && etagMatches(context.req.header("if-none-match"), assetEtag)
  ) {
    return new Response(null, {headers, status: 304});
  }
  copyAssetHeader(asset.headers, headers, "Content-Length");
  copyAssetHeader(asset.headers, headers, "Content-Type");
  return new Response(method === "HEAD" ? null : asset.body, {
    headers,
    status: 200,
  });
}

function copyAssetHeader(
  source: Headers,
  destination: Headers,
  name: string,
): void {
  const value = source.get(name);
  if (value !== null) destination.set(name, value);
}

function redirectWithRequestQuery(
  context: Context<HttpEnvironment>,
  pathname: string,
): Response {
  const requestUrl = new URL(context.req.url);
  return context.redirect(`${pathname}${requestUrl.search}`, 308);
}

function redirectToReview(
  context: Context<HttpEnvironment>,
  identity: Readonly<Record<string, string>>,
): Response {
  const requestUrl = new URL(context.req.url);
  for (const [name, value] of Object.entries(identity)) {
    requestUrl.searchParams.set(name, value);
  }
  return context.redirect(`/review?${requestUrl.searchParams.toString()}`, 308);
}
