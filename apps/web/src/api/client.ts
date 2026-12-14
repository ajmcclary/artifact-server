import { z } from "zod";

import {readBoundedReviewHtml} from "./bounded-text";
import {provenanceOutcomeSchema, viewsOutcomeSchema} from "./views.ts";
import {previewKinds} from "../review/workspace/preview-index.ts";
import {createPreviewLeaseStore} from "../review/preview-lease-store.ts";
import {
  type Permission,
  permissionOrder,
  type ProjectRole,
  projectRoleOrder,
} from "../review/settings/project-access-model.ts";
import {browserStorage} from "../ui/density-model.ts";
import {
  activityPageSchema,
  type ActivityListParams,
  activityFacetsSchema,
  activityQueryString,
  activitySummarySchema,
} from "./activity-contract";

export type {
  ActivityEntry,
  ActivityFacets,
  ActivityListParams,
  ActivityPageResponse,
  ActivitySegment,
  ActivitySummary,
  ActivityType,
} from "./activity-contract";

const accessSettingSchema = z.enum(["account_required", "public_link"]);
const membershipRoleSchema = z.enum(["administrator", "member"]);
const principalKindSchema = z.enum(["guest", "human", "service"]);
const capabilitySchema = z.enum([
  "agent:connect",
  "artifact:create",
  "comment:write",
  "content-session:issue",
  "artifact:manage:any",
  "artifact:publish:any",
  "artifact:read",
  "project:manage",
]);

const principalSchema = z.object({
  authorizedByPrincipalId: z.string().nullable(),
  capabilities: z.array(capabilitySchema),
  displayName: z.string().optional(),
  id: z.string(),
  installationId: z.string(),
  kind: principalKindSchema,
  membershipRole: membershipRoleSchema,
});

const disabledGitHistoryCapability = {
  limits: {
    fileCopyBytes: 10 * 1024 * 1024,
    logicalCopiedBytes: 0,
    logicalReservedBytes: 0,
    storageBudgetBytes: null,
    versionCopyBytes: 50 * 1024 * 1024,
  },
  provider: null,
  providerState: "disabled" as const,
};
const gitHistoryCapabilitySchema = z.object({
  limits: z.object({
    fileCopyBytes: z.number().int().nonnegative(),
    logicalCopiedBytes: z.number().int().nonnegative(),
    logicalReservedBytes: z.number().int().nonnegative(),
    storageBudgetBytes: z.number().int().nonnegative().nullable(),
    versionCopyBytes: z.number().int().nonnegative(),
  }),
  provider: z.literal("cloudflare-artifacts").nullable(),
  providerState: z.enum([
    "disabled",
    "checking",
    "available",
    "degraded",
    "misconfigured",
    "migration-required",
  ]),
});

/**
 * What this deployment offers beyond the shared surface. A deployment that
 * never learned the field is a deployment without the capability, so the
 * default keeps every gated affordance hidden rather than guessed at.
 */
const deploymentCapabilitiesSchema = z.object({
  gitHistory: gitHistoryCapabilitySchema.default(disabledGitHistoryCapability),
  linkedArtifacts: z.boolean(),
}).default({
  gitHistory: disabledGitHistoryCapability,
  linkedArtifacts: false,
});

const sessionSchema = z.object({
  authenticationMethod: z.enum(["bearer", "session"]),
  capabilities: deploymentCapabilitiesSchema,
  principal: principalSchema,
});

const accessContextSchema = z.discriminatedUnion("accessMode", [
  z.object({
    accessMode: z.literal("local_owner"),
    login: z.object({kind: z.literal("local_owner")}),
  }),
  z.object({
    accessMode: z.literal("private_team"),
    login: z.object({kind: z.enum(["oidc", "workos"])}),
  }),
]);

const sourceFreshnessSchema = z.enum([
  "in-sync",
  "missing",
  "modified",
  "unreadable",
]);

/** The linked file behind an artifact, as the local deployment reports it. */
const sourceBindingSchema = z.object({
  lastVerifiedAt: z.string(),
  path: z.string(),
  status: sourceFreshnessSchema,
});

const projectSchema = z.object({
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  id: z.string(),
  installationId: z.string(),
  name: z.string(),
});
const permissionSchema = z.enum(permissionOrder);
const projectRoleSchema = z.enum(projectRoleOrder);
const accessPolicySchema = z.object({
  members: z.object({ memberCeiling: z.array(permissionSchema).nullable() }),
  projects: z.object({ defaultMode: z.enum(["open", "restricted"]) }),
  shareLinks: z.object({
    enabled: z.boolean(),
    guestPermissionsMax: z.array(permissionSchema),
    linkCreators: z.enum(["sharers", "administrators"]),
    maxExpiryDays: z.number().int().nullable(),
  }),
});
const storedAccessPolicySchema = z.object({
  policy: accessPolicySchema,
  revision: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  updatedByPrincipalId: z.string().nullable(),
});
const projectAccessSchema = z.object({
  accessMode: z.enum(["open", "restricted"]),
  archived: z.boolean(),
  defaultMemberRole: projectRoleSchema,
  projectId: z.string(),
  revision: z.number().int().nonnegative(),
});
const accessGrantSchema = z.object({
  add: z.array(permissionSchema),
  artifactId: z.string().nullable(),
  createdAt: z.string(),
  createdByPrincipalId: z.string(),
  expiresAt: z.string().nullable(),
  id: z.string(),
  memberId: z.string(),
  projectId: z.string(),
  remove: z.array(permissionSchema),
  revision: z.number().int().positive(),
  role: projectRoleSchema,
  updatedAt: z.string(),
});
const accessSourceSchema = z.discriminatedUnion("layer", [
  z.object({ layer: z.literal("administrator") }),
  z.object({ layer: z.literal("project_default"), role: projectRoleSchema }),
  z.object({
    added: z.array(permissionSchema),
    grantId: z.string(),
    layer: z.enum(["project_grant", "artifact_grant"]),
    removed: z.array(permissionSchema),
    role: projectRoleSchema,
  }),
  z.object({ layer: z.literal("share_link"), shareLinkId: z.string() }),
  z.object({ layer: z.literal("policy"), removed: z.array(permissionSchema) }),
  z.object({
    layer: z.literal("state"),
    reason: z.enum(["archived", "deleted", "expired_grant"]),
    removed: z.array(permissionSchema),
  }),
]);
const effectiveAccessSchema = z.object({
  permissions: z.array(permissionSchema),
  sources: z.array(accessSourceSchema),
  subject: z.object({ displayName: z.string(), id: z.string() }),
});
const projectAccessDetailsSchema = z.object({
  access: projectAccessSchema,
  grants: z.array(accessGrantSchema),
  members: z.array(z.object({
    displayName: z.string(),
    effectiveRole: z.union([projectRoleSchema, z.literal("administrator")]),
    email: z.string(),
    memberId: z.string(),
    role: z.enum(["administrator", "member"]),
  })),
});
const policyWriteSchema = z.object({
  narrowed: z.object({ grants: z.number().int(), shareLinks: z.number().int() }),
  policy: storedAccessPolicySchema,
});

const shareLinkSchema = z.object({
  artifactId: z.string(),
  createdAt: z.string(),
  createdByName: z.string(),
  expiresAt: z.string().nullable(),
  guestCount: z.number().int().nonnegative(),
  id: z.string(),
  label: z.string(),
  permissions: z.array(z.enum(["artifact.view", "comment.read", "comment.write"])),
  projectId: z.string(),
  revision: z.number().int().positive(),
  revokedAt: z.string().nullable(),
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("latest") }),
    z.object({ kind: z.literal("pinned"), versionId: z.string() }),
  ]),
  url: z.url(),
});
const shareLinkInventoryPageSchema = z.object({
  items: z.array(shareLinkSchema.extend({ artifactName: z.string() })),
  nextCursor: z.string().nullable(),
});

export type AccessPolicy = z.infer<typeof accessPolicySchema>;
export type ShareLink = z.infer<typeof shareLinkSchema>;
export type ShareLinkInventoryPage = z.infer<typeof shareLinkInventoryPageSchema>;
/** What a sharer sets on a link. */
export interface ShareLinkSettings {
  readonly expiresAt: string | null;
  readonly label: string;
  readonly permissions: ShareLink["permissions"];
  readonly target: ShareLink["target"];
}
export type StoredAccessPolicy = z.infer<typeof storedAccessPolicySchema>;
export type ProjectAccess = z.infer<typeof projectAccessSchema>;
export type AccessGrant = z.infer<typeof accessGrantSchema>;
export type AccessSource = z.infer<typeof accessSourceSchema>;
export type EffectiveAccess = z.infer<typeof effectiveAccessSchema>;
export type ProjectAccessDetails = z.infer<typeof projectAccessDetailsSchema>;

/** A grant as a caller writes it. */
export interface GrantBody {
  readonly add: readonly Permission[];
  /** Null creates the grant. */
  readonly expectedRevision: number | null;
  readonly expiresAt: string | null;
  readonly remove: readonly Permission[];
  readonly role: ProjectRole;
}

const projectGitHistorySettingSchema = z.object({
  enabled: z.boolean(),
  projectId: z.string(),
  state: z.enum([
    "backfilling",
    "budget-limited",
    "degraded",
    "disabled",
    "ready",
    "waiting",
  ]),
});
const projectGitHistoryEstimateSchema = z.object({
  estimatedCopiedBytes: z.number().int().nonnegative(),
  estimatedPointerBytes: z.number().int().nonnegative(),
  notice: z.string(),
  operations: z.number().int().nonnegative(),
  projectId: z.string(),
  repositories: z.number().int().nonnegative(),
  versions: z.number().int().nonnegative(),
});

const artifactSchema = z.object({
  accessSetting: accessSettingSchema,
  createdAt: z.string(),
  currentVersionId: z.string(),
  deletedAt: z.string().nullable(),
  id: z.string(),
  name: z.string(),
  projectId: z.string(),
  tags: z.array(z.string()),
});

const manifestEntrySchema = z.object({
  disposition: z.enum(["attachment", "inline"]),
  mediaType: z.string(),
  path: z.string(),
  sha256: z.string(),
  size: z.number(),
});

const libraryResponseSchema = z.object({
  examined: z.number().int().nonnegative(),
  galleries: z.array(z.object({
    artifactId: z.string(),
    artifactName: z.string(),
    indexTitle: z.string(),
    items: z.array(z.object({
      activityAt: z.string(),
      createdAt: z.string(),
      description: z.string(),
      kind: z.enum(previewKinds),
      path: z.string(),
      id: z.string().optional(),
      unresolvedCount: z.number().int().nonnegative().optional(),
      capabilities: z.array(z.enum(["interactive", "template", "inspect", "present", "annotate", "download"])).optional(),
      references: z.array(z.string()).optional(),
      related: z.array(z.object({path: z.string(), title: z.string(), role: z.enum(["original", "pdf", "guide", "source"]).optional()})),
      section: z.string(),
      thumbnailPath: z.string().nullable(),
      title: z.string(),
      viewport: z.object({height: z.number(), width: z.number()}),
    })),
    projectId: z.string(),
    projectName: z.string(),
    versionId: z.string(),
  })),
  generatedAt: z.string(),
  truncated: z.boolean(),
  unreadable: z.array(z.string()),
});

/** The server-assembled Library: every readable gallery with page dates. */
export type LibraryResponse = z.infer<typeof libraryResponseSchema>;

const versionSchema = z.object({
  artifactId: z.string(),
  contentToken: z.string(),
  createdAt: z.string(),
  entryPath: z.string(),
  id: z.string(),
  manifestDigest: z.string(),
  number: z.number(),
  projectId: z.string(),
  publisherPrincipalId: z.string(),
  routingMode: z.enum(["static", "spa"]),
  // Candidate versions (CND-001): absent on servers that predate them.
  baseVersionId: z.string().nullable().default(null),
  state: z.enum(["mainline", "candidate", "promoted", "rejected", "superseded"]).default("mainline"),
});

const manifestSchema = z.object({
  digest: z.string(),
  entries: z.array(manifestEntrySchema),
  entryPath: z.string(),
  routingMode: z.enum(["static", "spa"]),
});

const artifactVersionSchema = z.object({
  links: z.object({ review: z.url(), version: z.url() }),
  manifest: manifestSchema,
  version: versionSchema,
});

const artifactStateSchema = z.object({
  artifact: artifactSchema,
  links: z.object({ artifact: z.url(), version: z.url() }),
  replayed: z.boolean(),
  version: versionSchema,
});

const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    details: z.object({ membersLosingAccess: z.number().int().nonnegative() }).optional(),
    message: z.string(),
  }),
});

const noContentStatuses = new Set([204, 205]);

export type AccessSetting = z.infer<typeof accessSettingSchema>;
export type DeploymentCapabilities = z.infer<typeof deploymentCapabilitiesSchema>;
export type SourceFreshness = z.infer<typeof sourceFreshnessSchema>;
export type SourceBinding = z.infer<typeof sourceBindingSchema>;
export type PrincipalCapability = z.infer<typeof capabilitySchema>;
export type Principal = z.infer<typeof principalSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type AccessContext = z.infer<typeof accessContextSchema>;
export type Project = z.infer<typeof projectSchema>;
export type ProjectGitHistorySetting = z.infer<typeof projectGitHistorySettingSchema>;
export type ProjectGitHistoryEstimate = z.infer<typeof projectGitHistoryEstimateSchema>;
export type Artifact = z.infer<typeof artifactSchema>;
export type ManifestEntry = z.infer<typeof manifestEntrySchema>;
export type Version = z.infer<typeof versionSchema>;
export type Manifest = z.infer<typeof manifestSchema>;
export type ArtifactVersion = z.infer<typeof artifactVersionSchema>;
export type ArtifactState = z.infer<typeof artifactStateSchema>;

const publicLinkItemSchema = z.object({
  artifact: artifactSchema,
  currentVersion: versionSchema,
  links: z.object({ public: z.url() }),
  madePublicAt: z.string().nullable(),
  madePublicBy: z.object({ name: z.string() }).nullable(),
  project: projectSchema,
});

const publicLinkPageSchema = z.object({
  nextCursor: z.string().nullable(),
  publicLinks: z.array(publicLinkItemSchema),
});

const makePublicLinkPrivateItemSchema = z.object({
  artifactId: z.string(),
  expectedCurrentVersionId: z.string(),
  idempotencyKey: z.string(),
  projectId: z.string(),
});

const publicLinkMutationResultSchema = z.discriminatedUnion("status", [
  z.object({
    artifactId: z.string(),
    currentVersionId: z.string(),
    projectId: z.string(),
    replayed: z.boolean(),
    status: z.literal("made_private"),
  }),
  z.object({
    artifactId: z.string(),
    error: z.object({code: z.string(), message: z.string()}),
    expectedCurrentVersionId: z.string(),
    projectId: z.string(),
    retry: z.enum(["not_retryable", "refresh_current_version", "same_command"]),
    status: z.literal("failed"),
  }),
]);

const publicLinkMutationResponseSchema = z.object({
  results: z.array(publicLinkMutationResultSchema),
  summary: z.object({
    failed: z.number().int().nonnegative(),
    requested: z.number().int().positive(),
    succeeded: z.number().int().nonnegative(),
  }),
  warning: z.string(),
});

export type PublicLinkItem = z.infer<typeof publicLinkItemSchema>;
export type PublicLinkPage = z.infer<typeof publicLinkPageSchema>;
export type MakePublicLinkPrivateItem = z.infer<
  typeof makePublicLinkPrivateItemSchema
>;
export type PublicLinkMutationResult = z.infer<
  typeof publicLinkMutationResultSchema
>;
export type PublicLinkMutationResponse = z.infer<
  typeof publicLinkMutationResponseSchema
>;

export interface ArtifactPage {
  readonly artifacts: readonly {
    readonly artifact: Artifact;
    readonly commentCount: number;
    readonly links: {
      readonly artifact: string;
      readonly management: string;
    };
    readonly versionCount: number;
  }[];
  readonly nextCursor: string | null;
}

export interface ArtifactDetails {
  readonly artifact: Artifact;
  readonly current: ArtifactVersion;
  readonly links: {
    readonly artifact: string;
    /** The artifact's own live origin; present only for a linked artifact. */
    readonly live?: string | undefined;
    readonly management: string;
  };
  /** Present only on a local deployment that linked this artifact to a file. */
  readonly sourceBinding?: SourceBinding | undefined;
}

export interface ArtifactAction {
  readonly action:
    | "candidate_promote"
    | "candidate_reject"
    | "candidate_stage"
    | "capture"
    | "change_access"
    | "change_tags"
    | "rename"
    | "comment_create"
    | "comment_delete"
    | "comment_reopen"
    | "comment_reply"
    | "comment_resolve"
    | "comment_update"
    | "delete"
    | "link"
    | "publish"
    | "relink"
    | "restore";
  readonly artifactId: string;
  readonly authorizedByPrincipalId: string | null;
  readonly createdAt: string;
  readonly id: string;
  readonly idempotencyKey: string;
  readonly principalId: string;
  readonly projectId: string;
  readonly versionId: string;
}

export interface ArtifactComparison {
  readonly added: readonly ManifestEntry[];
  readonly artifact: Artifact;
  readonly changed: readonly ComparedFile[];
  readonly from: Version;
  readonly links: { readonly from: string; readonly to: string };
  readonly removed: readonly ManifestEntry[];
  readonly renamed: readonly {
    readonly from: ManifestEntry;
    readonly to: ManifestEntry;
  }[];
  readonly to: Version;
  readonly unchangedCount: number;
}

export interface ComparedFile {
  readonly after: ManifestEntry;
  readonly before: ManifestEntry;
  readonly detail:
    | {
      readonly afterLineCount: number;
      readonly beforeLineCount: number;
      readonly change: {
        readonly after: readonly string[];
        readonly afterStartLine: number;
        readonly before: readonly string[];
        readonly beforeStartLine: number;
      } | null;
      readonly kind: "text";
    }
    | {
      readonly kind: "binary";
      readonly reason: "binary_or_invalid_utf8" | "text_limit_exceeded";
    };
  readonly links: { readonly after: string; readonly before: string };
}

const artifactPageSchema: z.ZodType<ArtifactPage> = z.object({
  artifacts: z.array(z.object({
    artifact: artifactSchema,
    commentCount: z.number().int().nonnegative(),
    links: z.object({ artifact: z.url(), management: z.url() }),
    versionCount: z.number().int().positive(),
  })),
  nextCursor: z.string().nullable(),
});

const artifactDetailsSchema: z.ZodType<ArtifactDetails> = z.object({
  artifact: artifactSchema,
  current: artifactVersionSchema,
  links: z.object({
    artifact: z.url(),
    live: z.url().optional(),
    management: z.url(),
  }),
  sourceBinding: sourceBindingSchema.optional(),
});

/** The link and capture answer: a published version plus the binding it read. */
const linkedPublicationSchema = z.object({
  artifact: artifactSchema,
  links: z.object({
    artifact: z.url(),
    live: z.url().optional(),
    version: z.url(),
  }),
  replayed: z.boolean(),
  sourceBinding: sourceBindingSchema,
  version: versionSchema,
});

export type LinkedPublication = z.infer<typeof linkedPublicationSchema>;

const actionSchema: z.ZodType<ArtifactAction> = z.object({
  action: z.enum([
    "candidate_promote",
    "candidate_reject",
    "candidate_stage",
    "capture",
    "change_access",
    "change_tags",
    "rename",
    "comment_create",
    "comment_delete",
    "comment_reopen",
    "comment_reply",
    "comment_resolve",
    "comment_update",
    "delete",
    "link",
    "publish",
    "relink",
    "restore",
  ]),
  artifactId: z.string(),
  authorizedByPrincipalId: z.string().nullable(),
  createdAt: z.string(),
  id: z.string(),
  idempotencyKey: z.string(),
  principalId: z.string(),
  projectId: z.string(),
  versionId: z.string(),
});

const comparedFileSchema: z.ZodType<ComparedFile> = z.object({
  after: manifestEntrySchema,
  before: manifestEntrySchema,
  detail: z.discriminatedUnion("kind", [
    z.object({
      afterLineCount: z.number(),
      beforeLineCount: z.number(),
      change: z.object({
        after: z.array(z.string()),
        afterStartLine: z.number(),
        before: z.array(z.string()),
        beforeStartLine: z.number(),
      }).nullable(),
      kind: z.literal("text"),
    }),
    z.object({
      kind: z.literal("binary"),
      reason: z.enum(["binary_or_invalid_utf8", "text_limit_exceeded"]),
    }),
  ]),
  links: z.object({ after: z.url(), before: z.url() }),
});

const comparisonSchema: z.ZodType<ArtifactComparison> = z.object({
  added: z.array(manifestEntrySchema),
  artifact: artifactSchema,
  changed: z.array(comparedFileSchema),
  from: versionSchema,
  links: z.object({ from: z.url(), to: z.url() }),
  removed: z.array(manifestEntrySchema),
  renamed: z.array(z.object({
    from: manifestEntrySchema,
    to: manifestEntrySchema,
  })),
  to: versionSchema,
  unchangedCount: z.number(),
});

const commentAnchorSchema = z.json();
const commentThreadStateSchema = z.enum(["open", "resolved"]);

const commentAuthorSchema = z.object({
  authorizedByPrincipalId: z.string().nullable(),
  displayName: z.string(),
  principalId: z.string(),
  principalKind: principalKindSchema,
});

const commentThreadSchema = z.object({
  anchor: commentAnchorSchema,
  artifactId: z.string(),
  author: commentAuthorSchema,
  body: z.string(),
  createdAt: z.string(),
  id: z.string(),
  links: z.object({ self: z.url(), version: z.url() }),
  path: z.string().nullable(),
  projectId: z.string(),
  replyCount: z.number(),
  resolvedAt: z.string().nullable(),
  resolvedBy: commentAuthorSchema.nullable(),
  state: commentThreadStateSchema,
  updatedAt: z.string(),
  versionId: z.string(),
});

const commentReplySchema = z.object({
  author: commentAuthorSchema,
  body: z.string(),
  createdAt: z.string(),
  id: z.string(),
  projectId: z.string(),
  threadId: z.string(),
  updatedAt: z.string(),
});

const commentThreadPageSchema = z.object({
  items: z.array(commentThreadSchema),
  nextCursor: z.string().nullable(),
  revision: z.number().int().nonnegative(),
});

const commentThreadDetailsSchema = z.object({
  replies: z.array(commentReplySchema),
  thread: commentThreadSchema,
});

const createdCommentThreadSchema = z.object({
  replayed: z.boolean(),
  thread: commentThreadSchema,
});

const createdCommentReplySchema = z.object({
  replayed: z.boolean(),
  reply: commentReplySchema,
});

/** Client-owned anchor JSON; Artifact Server stores and returns it unread. */
/** The comment wire contracts, shared by the guest client. */
export const commentSchemas = {
  createdReply: createdCommentReplySchema,
  createdThread: createdCommentThreadSchema,
  thread: commentThreadSchema,
  threadDetails: commentThreadDetailsSchema,
  threadPage: commentThreadPageSchema,
} as const;

export type CommentAnchor = z.infer<typeof commentAnchorSchema>;
export type CommentThreadState = z.infer<typeof commentThreadStateSchema>;
export type CommentAuthor = z.infer<typeof commentAuthorSchema>;
export type CommentThread = z.infer<typeof commentThreadSchema>;
export type CommentReply = z.infer<typeof commentReplySchema>;
export type CommentThreadPage = z.infer<typeof commentThreadPageSchema>;
export type CommentThreadDetails = z.infer<typeof commentThreadDetailsSchema>;
export type CreatedCommentThread = z.infer<typeof createdCommentThreadSchema>;
export type CreatedCommentReply = z.infer<typeof createdCommentReplySchema>;

/** Every filter the comment listing route accepts, with null meaning unset. */
export interface CommentThreadQuery {
  readonly cursor: string | null;
  /** Dispatched-thread visibility; unset leaves the server's own exclusion. */
  readonly dispatched: DispatchedThreadFilter | null;
  readonly limit: number | null;
  /** Client-known revision; when it matches the server's value the page is empty. */
  readonly revision: number | null;
  readonly since: string | null;
  readonly state: CommentThreadState | null;
  readonly versionId: string | null;
}

/** One composed thread, ready to be created on one exact saved version. */
export interface CommentDraft {
  readonly anchor: CommentAnchor;
  readonly body: string;
  /** One manifest entry path, or null to anchor the whole version. */
  readonly path: string | null;
}

/** One thread edit; omit a field to leave that part of the thread unchanged. */
export interface CommentThreadEdit {
  readonly anchor?: CommentAnchor;
  readonly body?: string;
  readonly state?: CommentThreadState;
}

const registeredAgentSchema = z.object({
  agentSessionId: z.string().nullable(),
  /** Derived from the agent's own claim polling; the poll is the heartbeat. */
  connected: z.boolean(),
  connectionKey: z.string(),
  createdAt: z.string(),
  displayName: z.string(),
  id: z.string(),
  /** Open slug, matching the server (`registeredAgentKindPattern`): nothing branches on it. */
  kind: z.string(),
  lastSeenAt: z.string(),
  principalId: z.string(),
  workingDirectory: z.string(),
});

const agentDispatchStateSchema = z.enum([
  "addressed",
  "canceled",
  "claimed",
  "delivered",
  "failed",
  "queued",
]);

const agentDispatchSchema = z.object({
  addressedAt: z.string().nullable(),
  agentDisplayName: z.string(),
  agentId: z.string(),
  canceledAt: z.string().nullable(),
  claimedAt: z.string().nullable(),
  createdAt: z.string(),
  deliveredAt: z.string().nullable(),
  failedAt: z.string().nullable(),
  failureReason: z.string().nullable(),
  id: z.string(),
  idempotencyKey: z.string(),
  leaseExpiresAt: z.string().nullable(),
  note: z.string().nullable(),
  projectId: z.string(),
  sender: commentAuthorSchema,
  state: agentDispatchStateSchema,
  threadIds: z.array(z.string()),
  updatedAt: z.string(),
});

const agentDispatchPageSchema = z.object({
  items: z.array(agentDispatchSchema),
  nextCursor: z.string().nullable(),
});

const createdAgentDispatchSchema = z.object({
  dispatch: agentDispatchSchema,
  replayed: z.boolean(),
});

export type RegisteredAgent = z.infer<typeof registeredAgentSchema>;
export type AgentDispatchState = z.infer<typeof agentDispatchStateSchema>;
export type AgentDispatch = z.infer<typeof agentDispatchSchema>;
export type AgentDispatchPage = z.infer<typeof agentDispatchPageSchema>;
export type CreatedAgentDispatch = z.infer<typeof createdAgentDispatchSchema>;

/**
 * Whether a comment listing hides, includes, or shows only the threads an
 * active dispatch carries. Leaving it unset keeps the server default, which
 * hides them: that is what makes a send consumptive.
 */
export type DispatchedThreadFilter = "exclude" | "include" | "only";

/** One bundle of comment threads, sent to one agent as a single message. */
export interface AgentDispatchDraft {
  readonly agentId: string;
  readonly note: string | null;
  /** Ordered thread ids, all open and undispatched at send time. */
  readonly threadIds: readonly string[];
}

/** Every filter the dispatch listing route accepts, with null meaning unset. */
export interface AgentDispatchQuery {
  readonly agentId: string | null;
  readonly cursor: string | null;
  readonly limit: number | null;
  readonly state: AgentDispatchState | null;
}

const agentActivitySchema = z.enum(["disconnected", "idle", "working"]);
const agentBeaconSchema = z.enum(["thinking", "replying"]);

/**
 * One registered agent with its derived presence. The activity fields ship
 * with the presence-capable server; they stay optional so a panel pointed at
 * an older deployment still renders liveness from `connected` alone.
 */
const agentPresenceSchema = z.object({
  activeDispatchId: z.string().nullable().optional(),
  activity: agentActivitySchema.optional(),
  agentSessionId: z.string().nullable(),
  beacon: agentBeaconSchema.nullable().optional(),
  capabilities: z.object({
    beacon: z.boolean(),
    evidence: z.enum(["channel", "mailbox", "native"]),
  }).optional(),
  /** Derived from the agent's own claim polling; the poll is the heartbeat. */
  connected: z.boolean(),
  connectionKey: z.string(),
  createdAt: z.string(),
  displayName: z.string(),
  id: z.string(),
  /** A validated slug; display metadata only, nothing branches on it. */
  kind: z.string(),
  lastActivityAt: z.string().optional(),
  lastSeenAt: z.string(),
  principalId: z.string(),
  workingDirectory: z.string(),
});

export type AgentActivity = z.infer<typeof agentActivitySchema>;
export type AgentBeacon = z.infer<typeof agentBeaconSchema>;
export type AgentPresence = z.infer<typeof agentPresenceSchema>;

/** What one bulk clear removed, and what an active send kept out of reach. */
const commentClearResultSchema = z.object({
  deleted: z.number().int().nonnegative(),
  skippedDispatched: z.number().int().nonnegative(),
});

export type CommentClearResult = z.infer<typeof commentClearResultSchema>;

const memberSchema = z.object({
  createdAt: z.string(),
  displayName: z.string(),
  email: z.string(),
  id: z.string(),
  installationId: z.string(),
  role: membershipRoleSchema,
  status: z.enum(["active", "inactive"]),
  updatedAt: z.string(),
});

const apiKeySchema = z.object({
  authorizedByPrincipalId: z.string(),
  capabilities: z.array(capabilitySchema),
  createdAt: z.string(),
  expiresAt: z.string(),
  id: z.string(),
  installationId: z.string(),
  name: z.string(),
  prefix: z.string(),
  principalId: z.string(),
  principalKind: principalKindSchema,
  revokedAt: z.string().nullable(),
  rotatedFromId: z.string().nullable(),
});

const nameReferenceSchema = z.object({ name: z.string() }).nullable();

const administeredMemberSchema = memberSchema.extend({
  admittedAt: z.string(),
  admittedBy: nameReferenceSchema,
  admittedHow: z.enum(["manual", "automatic", "owner", "invite"]).nullable(),
  lastActiveAt: z.string().nullable(),
});

const administeredApiKeySchema = apiKeySchema.extend({
  lastUsedAt: z.string().nullable(),
  ownerName: z.string().nullable(),
  revokedBy: nameReferenceSchema,
  status: z.enum(["active", "revoked", "expired"]),
});

const inviteStatusSchema = z.enum(["active", "expired", "revoked", "used"]);
const inviteKindSchema = z.enum(["link", "person"]);
const invitePreviewSchema = z.union([
  z.object({status: z.literal("invalid")}),
  z.object({
    expiresAt: z.string(),
    inviterName: z.string().nullable(),
    kind: inviteKindSchema,
    maskedEmail: z.string().nullable(),
    opens: z.object({artifactName: z.string(), versionNumber: z.number().int()}).nullable(),
    role: membershipRoleSchema,
    status: inviteStatusSchema,
    usesLeft: z.number().int(),
  }),
]);
const administeredInviteSchema = z.object({
  createdAt: z.string(),
  createdByName: z.string().nullable(),
  email: z.string().nullable(),
  expiresAt: z.string(),
  id: z.string(),
  kind: inviteKindSchema,
  maxUses: z.number().int(),
  opens: z.object({artifactId: z.string(), projectId: z.string(), versionId: z.string()}).nullable(),
  revokedAt: z.string().nullable(),
  role: membershipRoleSchema,
  status: inviteStatusSchema,
  tokenPrefix: z.string(),
  useCount: z.number().int(),
});

export type InvitePreview = z.infer<typeof invitePreviewSchema>;
export type AdministeredInvite = z.infer<typeof administeredInviteSchema>;
export type CreateInviteBody =
  | {readonly email: string; readonly expiresIn: "24h" | "7d" | "30d"; readonly kind: "person"; readonly opens?: {readonly artifactId: string; readonly projectId: string; readonly versionId: string}; readonly role: "administrator" | "member"}
  | {readonly expiresIn: "24h" | "7d" | "30d"; readonly kind: "link"; readonly maxUses: number; readonly opens?: {readonly artifactId: string; readonly projectId: string; readonly versionId: string}};

/** The token the join screen sends to the public invite endpoints. */
interface InviteTokenBody {
  readonly forceSignIn?: boolean;
  readonly token: string;
}

/** Same-origin public POST: no CSRF header and no session-expiry event. */
async function publicPost<T>(schema: z.ZodType<T>, path: string, body: InviteTokenBody): Promise<T> {
  const response = await fetch(path, {
    body: JSON.stringify(body),
    credentials: "same-origin",
    headers: {"Content-Type": "application/json"},
    method: "POST",
  });
  if (!response.ok) throw await parseFailure(response);
  return schema.parse(await response.json());
}

export type AdministeredMember = z.infer<typeof administeredMemberSchema>;
export type AdministeredApiKey = z.infer<typeof administeredApiKeySchema>;

export type InstallationMember = z.infer<typeof memberSchema>;
export type ManagedApiKey = z.infer<typeof apiKeySchema>;

const issuedKeySchema = z.object({
  apiKey: apiKeySchema,
  token: z.string(),
});

export type IssuedApiKey = z.infer<typeof issuedKeySchema>;

/** Structured facts some failures carry beside their code. */
export interface ApiErrorDetails {
  /** ACCESS_CHANGE_UNCONFIRMED: how many members a restriction removes. */
  readonly membersLosingAccess: number;
}

export class ApiError extends Error {
  readonly code: string;
  readonly details: ApiErrorDetails | null;
  readonly status: number;

  constructor(code: string, message: string, status: number, details: ApiErrorDetails | null = null) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.details = details;
    this.status = status;
  }
}

function readCsrfToken(): string {
  for (const candidate of document.cookie.split(";")) {
    const [rawName, ...rawValue] = candidate.trim().split("=");
    if (
      rawName === "artifact_csrf"
      || rawName === "__Host-artifact_csrf"
    ) {
      return decodeURIComponent(rawValue.join("="));
    }
  }
  throw new ApiError(
    "CSRF_TOKEN_MISSING",
    "Your browser session cannot authorize changes. Sign in again.",
    403,
  );
}

async function parseFailure(response: Response): Promise<ApiError> {
  try {
    const parsed = apiErrorBodySchema.safeParse(await response.json());
    if (parsed.success) {
      return new ApiError(
        parsed.data.error.code,
        parsed.data.error.message,
        response.status,
        parsed.data.error.details ?? null,
      );
    }
  } catch {
    return new ApiError(
      "INVALID_ERROR_RESPONSE",
      "Artifact Server returned an unreadable error response.",
      response.status,
    );
  }
  return new ApiError(
    "UNEXPECTED_ERROR_RESPONSE",
    "Artifact Server could not complete the request.",
    response.status,
  );
}

const previewLeases = createPreviewLeaseStore(browserStorage(), Date.now);

/** The signed-in principal whose preview leases may be reused; null forgets none and reuses none. */
export function setPreviewLeasePrincipal(principalId: string | null): void {
  previewLeases.setPrincipal(principalId);
}

function grantPath(projectId: string, artifactId: string | null, memberId: string): string {
  const project = `/api/v1/projects/${encodeURIComponent(projectId)}`;
  const scope = artifactId === null ? project : `${project}/artifacts/${encodeURIComponent(artifactId)}`;
  return `${scope}/grants/${encodeURIComponent(memberId)}`;
}

export function mutationHeaders(idempotencyKey?: string): Headers {
  const headers = new Headers({
    "Content-Type": "application/json",
    "X-CSRF-Token": readCsrfToken(),
  });
  if (idempotencyKey !== undefined) {
    headers.set("Idempotency-Key", idempotencyKey);
  }
  return headers;
}

function shareLinksPath(projectId: string, artifactId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/share-links`;
}

function shareLinkPath(link: Pick<ShareLink, "id" | "projectId">): string {
  return `/api/v1/projects/${encodeURIComponent(link.projectId)}/share-links/${encodeURIComponent(link.id)}`;
}

/** Fetch one JSON response and parse it against its contract; failures become ApiError. */
export async function request<T>(
  schema: z.ZodType<T>,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
  });
  notifySessionExpiry(response);
  if (!response.ok) throw await parseFailure(response);
  if (noContentStatuses.has(response.status)) {
    throw new ApiError(
      "EMPTY_RESPONSE",
      "Artifact Server returned no response data.",
      response.status,
    );
  }
  // A proxy's HTML error page or a truncated body is a contract failure, not a SyntaxError.
  const body: unknown = await response.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  if (body === undefined || !parsed.success) {
    throw new ApiError(
      "INVALID_SUCCESS_RESPONSE",
      "Artifact Server returned data that does not match the expected contract.",
      response.status,
    );
  }
  return parsed.data;
}

async function requestText(path: string): Promise<string> {
  const response = await fetch(path, { credentials: "same-origin" });
  notifySessionExpiry(response);
  if (!response.ok) throw await parseFailure(response);
  return readBoundedReviewHtml(response);
}

async function requestHead(path: string): Promise<void> {
  const response = await fetch(path, {
    credentials: "same-origin",
    method: "HEAD",
  });
  notifySessionExpiry(response);
  if (!response.ok) throw await parseFailure(response);
}

/** Send one request whose success carries no body; failures become ApiError. */
export async function requestNoContent(path: string, init: RequestInit): Promise<void> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
  });
  notifySessionExpiry(response);
  if (!response.ok) throw await parseFailure(response);
  if (!noContentStatuses.has(response.status)) {
    throw new ApiError(
      "UNEXPECTED_RESPONSE",
      "Artifact Server returned unexpected response data.",
      response.status,
    );
  }
}

function projectQuery(projectId: string): string {
  return `projectId=${encodeURIComponent(projectId)}`;
}

function versionAssetUrl(
  route: "file" | "media",
  projectId: string,
  artifactId: string,
  versionId: string,
  path: string,
): string {
  return `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/${route}?${new URLSearchParams({
    path,
    projectId,
  })}`;
}

function notifySessionExpiry(response: Response): void {
  if (response.status === 401) {
    window.dispatchEvent(new Event("artifact-session-expired"));
  }
}

export const api = {
  accessContext: () => request(accessContextSchema, "/auth/context"),
  localOwnerSession: () => requestNoContent("/auth/local-owner", {
    method: "POST",
  }),
  session: () => request(sessionSchema, "/api/v1/session"),
  listActivity: (params: ActivityListParams) =>
    request(activityPageSchema, `/api/v1/activity${activityQueryString(params)}`),
  /** Counts for the Activity filter row: people, every entry, and those matching the filters. */
  activityFacets: (params: Omit<ActivityListParams, "cursor" | "limit">) =>
    request(activityFacetsSchema, `/api/v1/activity/facets${activityQueryString(params)}`),
  library: () => request(libraryResponseSchema, "/api/v1/library"),
  activitySummary: (projects: readonly string[] = []) =>
    request(
      activitySummarySchema,
      `/api/v1/activity/summary${activityQueryString({ projects })}`,
    ),
  logout: async () => {
    await requestNoContent("/api/v1/session/logout", {
      headers: mutationHeaders(),
      method: "POST",
    });
    previewLeases.forgetPrincipal();
    // Drafts and other departing-principal state listen for this.
    window.dispatchEvent(new Event("artifact-session-logout"));
  },
  publicLinks: (cursor: string | null) => {
    const query = new URLSearchParams({ limit: "25" });
    if (cursor !== null) query.set("cursor", cursor);
    return request(
      publicLinkPageSchema,
      `/api/v1/administration/public-links?${query}`,
    );
  },
  makePublicLinksPrivate: (
    items: readonly MakePublicLinkPrivateItem[],
  ) => request(
    publicLinkMutationResponseSchema,
    "/api/v1/administration/public-links/make-private",
    {
      body: JSON.stringify({ items }),
      headers: mutationHeaders(),
      method: "POST",
    },
  ),
  projects: () => request(
    z.object({ projects: z.array(projectSchema) }),
    "/api/v1/projects",
  ).then(({ projects }) => projects),
  createProject: (name: string) => request(
    z.object({ project: projectSchema }),
    "/api/v1/projects",
    {
      body: JSON.stringify({ name }),
      headers: mutationHeaders(),
      method: "POST",
    },
  ).then(({ project }) => project),
  accessPolicy: () => request(
    z.object({ policy: storedAccessPolicySchema }),
    "/api/v1/access-policy",
  ).then(({ policy }) => policy),
  putAccessPolicy: (policy: AccessPolicy, expectedRevision: number) => request(
    policyWriteSchema,
    "/api/v1/access-policy",
    { body: JSON.stringify({ expectedRevision, policy }), headers: mutationHeaders(), method: "PUT" },
  ),
  projectAccess: (projectId: string) => request(
    projectAccessDetailsSchema,
    `/api/v1/projects/${encodeURIComponent(projectId)}/access`,
  ),
  changeProjectAccess: (
    projectId: string,
    body: {
      readonly accessMode: ProjectAccess["accessMode"];
      readonly confirmMembersLosingAccess: number | null;
      readonly defaultMemberRole: ProjectRole;
      readonly expectedRevision: number;
    },
  ) => request(
    z.object({ access: projectAccessSchema }),
    `/api/v1/projects/${encodeURIComponent(projectId)}/access`,
    { body: JSON.stringify(body), headers: mutationHeaders(), method: "PATCH" },
  ).then(({ access }) => access),
  putGrant: (projectId: string, artifactId: string | null, memberId: string, body: GrantBody) => request(
    z.object({ grant: accessGrantSchema }),
    grantPath(projectId, artifactId, memberId),
    { body: JSON.stringify(body), headers: mutationHeaders(), method: "PUT" },
  ).then(({ grant }) => grant),
  deleteGrant: (projectId: string, artifactId: string | null, memberId: string, expectedRevision: number) =>
    requestNoContent(
      `${grantPath(projectId, artifactId, memberId)}?expectedRevision=${expectedRevision}`,
      { headers: mutationHeaders(), method: "DELETE" },
    ),
  /** The caller's own access, or `subject`'s when the caller administers the scope. */
  effectiveAccess: (projectId: string, artifactId: string | null, subject?: string) => {
    const base = artifactId === null
      ? `/api/v1/projects/${encodeURIComponent(projectId)}/access/effective`
      : `/api/v1/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/access`;
    return request(
      effectiveAccessSchema,
      subject === undefined ? base : `${base}?subject=${encodeURIComponent(subject)}`,
    );
  },
  shareLinks: (projectId: string, artifactId: string) => request(
    z.object({ links: z.array(shareLinkSchema) }),
    shareLinksPath(projectId, artifactId),
  ).then(({ links }) => links),
  createShareLink: (projectId: string, artifactId: string, settings: ShareLinkSettings) => request(
    z.object({ link: shareLinkSchema }),
    shareLinksPath(projectId, artifactId),
    { body: JSON.stringify(settings), headers: mutationHeaders(), method: "POST" },
  ).then(({ link }) => link),
  updateShareLink: (link: ShareLink, settings: ShareLinkSettings) => request(
    z.object({ link: shareLinkSchema }),
    shareLinkPath(link),
    { body: JSON.stringify({ ...settings, expectedRevision: link.revision }), headers: mutationHeaders(), method: "PATCH" },
  ).then(({ link: updated }) => updated),
  rotateShareLink: (link: ShareLink) => request(
    z.object({ link: shareLinkSchema }),
    `${shareLinkPath(link)}/rotate`,
    { body: JSON.stringify({ expectedRevision: link.revision }), headers: mutationHeaders(), method: "POST" },
  ).then(({ link: rotated }) => rotated),
  revokeShareLink: (link: Pick<ShareLink, "id" | "projectId">) => request(
    z.object({ link: shareLinkSchema }),
    shareLinkPath(link),
    { headers: mutationHeaders(), method: "DELETE" },
  ).then(({ link: revoked }) => revoked),
  shareLinkInventory: (cursor: string | null) => {
    const query = new URLSearchParams({ limit: "25" });
    if (cursor !== null) query.set("cursor", cursor);
    return request(shareLinkInventoryPageSchema, `/api/v1/share-links?${query}`);
  },
  memberGrants: (memberId: string) => request(
    z.object({ grants: z.array(accessGrantSchema) }),
    `/api/v1/members/${encodeURIComponent(memberId)}/grants`,
  ).then(({ grants }) => grants),
  renameProject: (projectId: string, name: string) => request(
    z.object({ project: projectSchema }),
    `/api/v1/projects/${encodeURIComponent(projectId)}`,
    {
      body: JSON.stringify({ name }),
      headers: mutationHeaders(),
      method: "PATCH",
    },
  ).then(({ project }) => project),
  archiveProject: (projectId: string) => request(
    z.object({ project: projectSchema }),
    `/api/v1/projects/${encodeURIComponent(projectId)}/archive`,
    { headers: mutationHeaders(), method: "POST" },
  ).then(({ project }) => project),
  unarchiveProject: (projectId: string) => request(
    z.object({ project: projectSchema }),
    `/api/v1/projects/${encodeURIComponent(projectId)}/unarchive`,
    { headers: mutationHeaders(), method: "POST" },
  ).then(({ project }) => project),
  projectGitHistory: (projectId: string) => request(
    z.object({gitHistory: projectGitHistorySettingSchema}),
    `/api/v1/projects/${encodeURIComponent(projectId)}/git-history`,
  ).then(({gitHistory}) => gitHistory),
  estimateProjectGitHistory: (projectId: string) => request(
    z.object({estimate: projectGitHistoryEstimateSchema}),
    `/api/v1/projects/${encodeURIComponent(projectId)}/git-history/estimate`,
    {headers: mutationHeaders(), method: "POST"},
  ).then(({estimate}) => estimate),
  setProjectGitHistory: (projectId: string, enabled: boolean) => request(
    z.object({gitHistory: projectGitHistorySettingSchema}),
    `/api/v1/projects/${encodeURIComponent(projectId)}/git-history`,
    {
      body: JSON.stringify(enabled
        ? {confirmEstimate: true, enabled: true}
        : {enabled: false}),
      headers: mutationHeaders(),
      method: "PUT",
    },
  ).then(({gitHistory}) => gitHistory),
  artifacts: (
    projectId: string,
    cursor: string | null,
    tags: readonly string[],
    search = "",
    options: {
      readonly comments?: "all" | "with" | "without";
      readonly sort?: "comments" | "newest";
    } = {},
  ) => {
    const query = new URLSearchParams({ limit: "25", projectId });
    query.set("comments", options.comments ?? "all");
    query.set("sort", options.sort ?? "newest");
    if (cursor !== null) query.set("cursor", cursor);
    for (const tag of tags) query.append("tag", tag);
    if (search.trim() !== "") query.set("search", search.trim());
    return request(artifactPageSchema, `/api/v1/artifacts?${query}`);
  },
  artifact: (projectId: string, artifactId: string) => request(
    artifactDetailsSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}?${projectQuery(projectId)}`,
  ),
  versions: (projectId: string, artifactId: string) => request(
    z.object({
      artifactId: z.string(),
      versions: z.array(z.object({
        links: z.object({ review: z.url(), version: z.url() }),
        version: versionSchema,
      })),
    }),
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions?${projectQuery(projectId)}`,
  ).then(({ versions }) => versions),
  version: (projectId: string, artifactId: string, versionId: string) => request(
    artifactVersionSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}?${projectQuery(projectId)}`,
  ),
  actions: (projectId: string, artifactId: string, cursor: string | null) => {
    const query = new URLSearchParams({ limit: "50", projectId });
    if (cursor !== null) query.set("cursor", cursor);
    return request(
      z.object({
        actions: z.array(actionSchema),
        nextCursor: z.string().nullable(),
      }),
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}/actions?${query}`,
    );
  },
  comparison: (
    projectId: string,
    artifactId: string,
    fromVersionId: string,
    toVersionId: string,
  ) => request(
    comparisonSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comparisons?${new URLSearchParams({
      fromVersionId,
      projectId,
      toVersionId,
    })}`,
  ),
  restore: (
    projectId: string,
    artifactId: string,
    expectedCurrentVersionId: string,
    versionId: string,
    idempotencyKey: string,
  ) => request(
    artifactStateSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/restore?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({ expectedCurrentVersionId, versionId }),
      headers: mutationHeaders(idempotencyKey),
      method: "POST",
    },
  ),
  /** Make an open candidate current; the server refuses keys and agents (CND-004). */
  promoteCandidate: (projectId: string, artifactId: string, versionId: string, idempotencyKey: string) => request(
    artifactStateSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/promote?${projectQuery(projectId)}`,
    {headers: mutationHeaders(idempotencyKey), method: "POST"},
  ),
  /** Close an open candidate without making it current; its bytes and comments are kept (CND-005). */
  rejectCandidate: (projectId: string, artifactId: string, versionId: string, idempotencyKey: string) => request(
    artifactStateSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/reject?${projectQuery(projectId)}`,
    {body: JSON.stringify({outcome: "rejected"}), headers: mutationHeaders(idempotencyKey), method: "POST"},
  ),
  changeAccess: (
    projectId: string,
    artifactId: string,
    expectedCurrentVersionId: string,
    accessSetting: AccessSetting,
    idempotencyKey: string,
  ) => request(
    artifactStateSchema.extend({ warning: z.string().nullable() }),
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/access?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({ accessSetting, expectedCurrentVersionId }),
      headers: mutationHeaders(idempotencyKey),
      method: "PATCH",
    },
  ),
  renameArtifact: (
    projectId: string,
    artifactId: string,
    expectedCurrentVersionId: string,
    expectedName: string,
    name: string,
    idempotencyKey: string,
  ) => request(
    artifactStateSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/name?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({expectedCurrentVersionId, expectedName, name}),
      headers: mutationHeaders(idempotencyKey),
      method: "PATCH",
    },
  ),
  changeTags: (
    projectId: string,
    artifactId: string,
    expectedCurrentVersionId: string,
    tags: readonly string[],
    idempotencyKey: string,
  ) => request(
    artifactStateSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/tags?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({ expectedCurrentVersionId, tags }),
      headers: mutationHeaders(idempotencyKey),
      method: "PATCH",
    },
  ),
  deleteArtifact: (
    projectId: string,
    artifactId: string,
    expectedCurrentVersionId: string,
    idempotencyKey: string,
  ) => request(
    z.object({
      artifact: artifactSchema.extend({ deletedAt: z.string() }),
      replayed: z.boolean(),
      retainedVersionCount: z.number(),
    }),
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({ expectedCurrentVersionId }),
      headers: mutationHeaders(idempotencyKey),
      method: "DELETE",
    },
  ),
  /**
   * Save the linked file's current bytes as a new immutable version. Capturing
   * a binding that is already in sync replays the current version instead of
   * committing a second identical one.
   */
  captureArtifact: (
    projectId: string,
    artifactId: string,
    expectedCurrentVersionId: string,
    idempotencyKey: string,
  ) => request(
    linkedPublicationSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/capture?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({ expectedCurrentVersionId }),
      headers: mutationHeaders(idempotencyKey),
      method: "POST",
    },
  ),
  /**
   * Enter the artifact's live origin: the answer is a one-use bootstrap URL
   * that exchanges itself for the content cookie, exactly like a version's
   * content session, and then streams the file's current bytes.
   */
  liveSession: (projectId: string, artifactId: string) => request(
    z.object({ bootstrapUrl: z.url(), expiresAt: z.string() }),
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/live-sessions?${projectQuery(projectId)}`,
    { headers: mutationHeaders(), method: "POST" },
  ),
  contentSession: (
    projectId: string,
    artifactId: string,
    versionId?: string,
    path?: string,
  ) => {
    const versionPath = versionId === undefined
      ? ""
      : `/versions/${encodeURIComponent(versionId)}`;
    const query = new URLSearchParams({ projectId });
    if (path !== undefined) query.set("path", path);
    return request(
      z.object({
        bootstrapUrl: z.url(),
        expiresAt: z.string(),
        versionId: z.string(),
      }),
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}${versionPath}/content-sessions?${query}`,
      { headers: mutationHeaders(), method: "POST" },
    );
  },
  previewLease: async (
    projectId: string,
    artifactId: string,
    versionId: string,
  ) => {
    // Confirming a remembered lease keeps the preview on one origin, so the browser cache serves it.
    const reuse = previewLeases.reusableBaseUrl(versionId);
    const lease = await request(
      z.object({
        baseUrl: z.url(),
        expiresAt: z.string(),
        versionId: z.string(),
      }),
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/preview-leases?${projectQuery(projectId)}`,
      reuse === null
        ? {headers: mutationHeaders(), method: "POST"}
        : {body: JSON.stringify({reuse}), headers: mutationHeaders(), method: "POST"},
    );
    if (lease.versionId === versionId) previewLeases.remember(lease);
    return lease;
  },
  versionViews: (projectId: string, artifactId: string, versionId: string) =>
    request(
      viewsOutcomeSchema,
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/views?${projectQuery(projectId)}`,
    ),
  versionProvenance: (projectId: string, artifactId: string, versionId: string) =>
    request(
      provenanceOutcomeSchema,
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/provenance?${projectQuery(projectId)}`,
    ),
  versionFile: (
    projectId: string,
    artifactId: string,
    versionId: string,
    path: string,
  ) => requestText(versionAssetUrl(
    "file",
    projectId,
    artifactId,
    versionId,
    path,
  )),
  versionFileUrl: (
    projectId: string,
    artifactId: string,
    versionId: string,
    path: string,
  ) => versionAssetUrl("file", projectId, artifactId, versionId, path),
  versionArchiveUrl: (
    projectId: string,
    artifactId: string,
    versionId: string,
  ) => `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/archive?${projectQuery(projectId)}`,
  versionMediaUrl: (
    projectId: string,
    artifactId: string,
    versionId: string,
    path: string,
  ) => versionAssetUrl("media", projectId, artifactId, versionId, path),
  probeVersionMedia: (
    projectId: string,
    artifactId: string,
    versionId: string,
    path: string,
  ) => requestHead(versionAssetUrl(
    "media",
    projectId,
    artifactId,
    versionId,
    path,
  )),
  comments: (
    projectId: string,
    artifactId: string,
    query: CommentThreadQuery,
  ) => {
    const search = new URLSearchParams({ projectId });
    if (query.cursor !== null) search.set("cursor", query.cursor);
    if (query.dispatched !== null) search.set("dispatched", query.dispatched);
    if (query.limit !== null) search.set("limit", String(query.limit));
    if (query.revision !== null) search.set("revision", String(query.revision));
    if (query.since !== null) search.set("since", query.since);
    if (query.state !== null) search.set("state", query.state);
    if (query.versionId !== null) search.set("versionId", query.versionId);
    return request(
      commentThreadPageSchema,
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comments?${search}`,
    );
  },
  comment: (projectId: string, artifactId: string, threadId: string) => request(
    commentThreadDetailsSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}?${projectQuery(projectId)}`,
  ),
  createComment: (
    projectId: string,
    artifactId: string,
    versionId: string,
    draft: CommentDraft,
    idempotencyKey: string,
  ) => request(
    createdCommentThreadSchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/versions/${encodeURIComponent(versionId)}/comments?${projectQuery(projectId)}`,
    {
      body: JSON.stringify(
        draft.path === null
          ? { anchor: draft.anchor, body: draft.body }
          : { anchor: draft.anchor, body: draft.body, path: draft.path },
      ),
      headers: mutationHeaders(idempotencyKey),
      method: "POST",
    },
  ),
  updateComment: (
    projectId: string,
    artifactId: string,
    threadId: string,
    edit: CommentThreadEdit,
  ) => request(
    z.object({ thread: commentThreadSchema }),
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}?${projectQuery(projectId)}`,
    {
      body: JSON.stringify(edit),
      headers: mutationHeaders(),
      method: "PATCH",
    },
  ).then(({ thread }) => thread),
  deleteComment: (projectId: string, artifactId: string, threadId: string) =>
    requestNoContent(
      `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}?${projectQuery(projectId)}`,
      { headers: mutationHeaders(), method: "DELETE" },
    ),
  createCommentReply: (
    projectId: string,
    artifactId: string,
    threadId: string,
    body: string,
    idempotencyKey: string,
  ) => request(
    createdCommentReplySchema,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}/replies?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({ body }),
      headers: mutationHeaders(idempotencyKey),
      method: "POST",
    },
  ),
  updateCommentReply: (
    projectId: string,
    artifactId: string,
    threadId: string,
    replyId: string,
    body: string,
  ) => request(
    z.object({ reply: commentReplySchema }),
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}/replies/${encodeURIComponent(replyId)}?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({ body }),
      headers: mutationHeaders(),
      method: "PATCH",
    },
  ).then(({ reply }) => reply),
  deleteCommentReply: (
    projectId: string,
    artifactId: string,
    threadId: string,
    replyId: string,
  ) => requestNoContent(
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}/replies/${encodeURIComponent(replyId)}?${projectQuery(projectId)}`,
    { headers: mutationHeaders(), method: "DELETE" },
  ),
  agents: () => request(
    z.object({ items: z.array(registeredAgentSchema) }),
    "/api/v1/agents",
  ).then(({ items }) => items),
  agentDispatches: (projectId: string, query: AgentDispatchQuery) => {
    const search = new URLSearchParams({ projectId });
    if (query.agentId !== null) search.set("agentId", query.agentId);
    if (query.cursor !== null) search.set("cursor", query.cursor);
    if (query.limit !== null) search.set("limit", String(query.limit));
    if (query.state !== null) search.set("state", query.state);
    return request(agentDispatchPageSchema, `/api/v1/agent-dispatches?${search}`);
  },
  createAgentDispatch: (
    projectId: string,
    draft: AgentDispatchDraft,
    idempotencyKey: string,
  ) => request(
    createdAgentDispatchSchema,
    `/api/v1/agent-dispatches?${projectQuery(projectId)}`,
    {
      body: JSON.stringify({
        agentId: draft.agentId,
        note: draft.note,
        threadIds: draft.threadIds,
      }),
      headers: mutationHeaders(idempotencyKey),
      method: "POST",
    },
  ),
  cancelAgentDispatch: (projectId: string, dispatchId: string) => request(
    z.object({ dispatch: agentDispatchSchema }),
    `/api/v1/agent-dispatches/${encodeURIComponent(dispatchId)}/cancel?${projectQuery(projectId)}`,
    { headers: mutationHeaders(), method: "POST" },
  ).then(({ dispatch }) => dispatch),
  members: () => request(
    z.object({ members: z.array(administeredMemberSchema) }),
    "/api/v1/members",
  ).then(({ members }) => members),
  admitMember: (
    displayName: string,
    email: string,
    role: "administrator" | "member",
  ) => request(
    z.object({ member: memberSchema }),
    "/api/v1/members",
    {
      body: JSON.stringify({ displayName, email, role }),
      headers: mutationHeaders(),
      method: "POST",
    },
  ).then(({ member }) => member),
  deactivateMember: (memberId: string) => request(
    z.object({ member: memberSchema }),
    `/api/v1/members/${encodeURIComponent(memberId)}/deactivate`,
    { headers: mutationHeaders(), method: "POST" },
  ).then(({ member }) => member),
  reactivateMember: (memberId: string) => request(
    z.object({ member: memberSchema }),
    `/api/v1/members/${encodeURIComponent(memberId)}/reactivate`,
    { headers: mutationHeaders(), method: "POST" },
  ).then(({ member }) => member),
  previewInvite: (token: string) => publicPost(invitePreviewSchema, "/auth/invites/preview", {token}),
  startInvite: (token: string, forceSignIn: boolean) => publicPost(
    z.union([z.object({authorizationUrl: z.string()}), invitePreviewSchema]),
    "/auth/invites/start",
    {forceSignIn, token},
  ),
  invites: () => request(
    z.object({invites: z.array(administeredInviteSchema)}),
    "/api/v1/invites",
  ).then(({invites}) => invites),
  createInvite: (body: CreateInviteBody) => request(
    z.object({invite: administeredInviteSchema, url: z.string()}),
    "/api/v1/invites",
    {body: JSON.stringify(body), headers: mutationHeaders(), method: "POST"},
  ),
  revokeInvite: (inviteId: string) => request(
    z.object({invite: administeredInviteSchema}),
    `/api/v1/invites/${encodeURIComponent(inviteId)}/revoke`,
    {headers: mutationHeaders(), method: "POST"},
  ).then(({invite}) => invite),
  apiKeys: () => request(
    z.object({ apiKeys: z.array(administeredApiKeySchema) }),
    "/api/v1/api-keys",
  ).then(({ apiKeys }) => apiKeys),
  issueApiKey: (
    name: string,
    expiresAt: string,
    capabilities: readonly PrincipalCapability[],
    memberId?: string,
  ) => request(
    issuedKeySchema,
    "/api/v1/api-keys",
    {
      body: JSON.stringify(
        memberId === undefined
          ? { capabilities, expiresAt, name }
          : { capabilities, expiresAt, memberId, name },
      ),
      headers: mutationHeaders(),
      method: "POST",
    },
  ),
  rotateApiKey: (keyId: string) => request(
    issuedKeySchema,
    `/api/v1/api-keys/${encodeURIComponent(keyId)}/rotate`,
    { headers: mutationHeaders(), method: "POST" },
  ),
  revokeApiKey: (keyId: string) => request(
    z.object({ apiKey: apiKeySchema }),
    `/api/v1/api-keys/${encodeURIComponent(keyId)}/revoke`,
    { headers: mutationHeaders(), method: "POST" },
  ).then(({ apiKey }) => apiKey),
  /** The registered agents with their derived presence, for live surfaces. */
  agentPresence: () => request(
    z.object({ items: z.array(agentPresenceSchema) }),
    "/api/v1/agents",
  ).then(({ items }) => items),
  /**
   * Delete this artifact's resolved (or all) comment threads in one action.
   * Threads an active send carries are skipped and counted, never deleted.
   */
  clearComments: (
    projectId: string,
    artifactId: string,
    state: "all" | "resolved",
    versionId: string | null,
  ) => request(
    commentClearResultSchema,
    `/api/v1/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/comments/clear`,
    {
      body: JSON.stringify(
        versionId === null ? { state } : { state, versionId },
      ),
      headers: mutationHeaders(),
      method: "POST",
    },
  ),
};
