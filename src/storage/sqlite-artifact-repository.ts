import type {ReviewRevision, ReviewSetStore} from "../core/review-sets.js";
import {sqliteInsertReview, sqliteReviewHeads, reviewParameters, reviewRows, sqliteSelectReview, reviewTable} from "../storage/review-sets.js";
import {principalKindFromStorage, storedPrincipalKind, storedPrincipalKindOrNull} from "../core/identity.js";
import {
  acceptedVersionSql,
  acceptedVersionStateSqlList,
  versionListFilterSql,
  versionStateSqlList,
} from "./version-state-sql.js";
import {artifactIdsJson} from "./access-rows.js";
import {committedStagingCleanupRepository} from "./committed-staging-cleanup.js";
import { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import {
  AgentDispatchNotFound,
  ArtifactMutationConflict,
  ArtifactNotFound,
  CandidateNotOpen,
  CandidateStale,
  CommentNotFound,
  CommentResolved,
  DispatchStateConflict,
  IdempotencyConflict,
  InvalidDispatch,
  PublishConflict,
  UploadClosed,
  UploadExpired,
  UploadFileNotFound,
  UploadIncomplete,
  UploadNotFound,
  UploadPreparationLeaseLost,
  VersionNotFound,
  VersionNotRestorable,
  ProjectConflict,
  ProjectArchived,
  ProjectNotFound,
} from "../core/errors.js";
import {principalKinds} from "../core/identity.js";
import type {
  ProjectGitHistoryProgress,
  StoredProjectGitHistorySetting,
  StoreProjectGitHistorySetting,
} from "../application/project-git-history.js";
import {normalizeArtifactSearchText} from "../application/artifact-tags.js";
import {
  accessSettings,
  agentBeaconStates,
  agentDispatchStates,
  artifactActionKinds,
  commentThreadStates,
  dispatchHoldsCommentThread,
  dispatchedThreadFilters,
  fileDispositions,
  parseStoredAgentCapabilities,
  preparationStates,
  routingModes,
  sourceFreshnessStates,
  uploadStatuses,
  versionStates,
  isAcceptedVersionState,
  type VersionListFilter,
  defaultProjectId,
  defaultProjectName,
  type AgentDispatchCreation,
  type AgentDispatchPage,
  type AgentDispatchRecord,
  type ArtifactActionPage,
  type ArtifactActionRecord,
  type ArtifactDeletion,
  type ArtifactPage,
  type ArtifactRecord,
  type ArtifactState,
  type ArtifactTombstone,
  type ArtifactVersion,
  type CommentAuthor,
  type CommentReplyCreation,
  type CommentReplyRecord,
  type CommentThreadClearing,
  type CommentThreadCreation,
  type CommentThreadDeletion,
  type CommentThreadPage,
  type CommentThreadRecord,
  type ContentBootstrapRecord,
  type ContentSessionRecord,
  type ManifestEntry,
  type ManifestEntryPage,
  type PageCursor,
  type PublishedVersion,
  type ProjectRecord,
  type RegisteredAgentPresence,
  type RegisteredAgentRecord,
  type SourceBindingRecord,
  type StagedUpload,
  type StagedUploadFile,
  type VersionContent,
  type VersionRecord,
} from "../core/model.js";
import type {
  ActivityLog,
  ActivityCountQuery,
  ActivityFacets,
  ActivityPage,
  ActivityQuery,
  ActivitySummary,
  AgentDispatchRepository,
  ArtifactRepository,
  CancelAgentDispatch,
  ChangeArtifactAccessSetting,
  ChangeArtifactTags,
  RenameArtifact,
  ClearCommentThreads,
  CommentRepository,
  CreateAgentDispatch,
  CommitArtifactVersion,
  CommitCapturedVersion,
  CommitLinkedArtifact,
  CommitNewArtifact,
  ContentSessionRepository,
  CreateCommentReply,
  CreateCommentThread,
  CreateContentBootstrap,
  CreatePreviewLease,
  CreateStagedUpload,
  DeleteArtifact,
  DeleteCommentReply,
  DeleteCommentThread,
  ExchangeContentBootstrap,
  ExpiredStagedUpload,
  ListAgentDispatches,
  ListArtifactActions,
  ListArtifacts,
  ListCommentThreads,
  MarkDispatchDelivered,
  MarkDispatchFailed,
  RecordAgentActivity,
  RecordSourceFreshness,
  RegisterAgent,
  RelinkSourceBinding,
  UpdateCommentReply,
  UpdateCommentThread,
  PublicationSource,
  ProjectRepository,
  CreateProject,
  RenameProject,
  RestoreArtifactVersion,
  SetProjectArchive,
  SourceBindingRepository,
  SourceBindingWrite,
  StagedUploadRepository,
  StagedUploadFileSlot,
  UploadPreparationClaim,
  CloseCandidateVersion,
  PromoteCandidateVersion,
} from "../core/ports.js";
import {
  agentDispatchLeaseMilliseconds,
  agentUnavailableStalenessMilliseconds,
  registeredAgentRetentionMilliseconds,
} from "../core/publishing-limits.js";
import { createManifest } from "../manifest/create-manifest.js";
import {actorSnapshotOfAuthor} from "../core/action-attribution.js";
import {
  type ActionInsert,
  attributedInsert,
  companionIdempotencyKey,
  positionalActionInsertOnceSql,
  positionalActionInsertSql,
  positionalActionOnceValues,
  positionalActionValues,
  publicLinkTransition,
} from "./action-insert.js";
import {
  artifactHistoryActionKindSql,
  sqliteActionsRebuildStatements,
  sqliteActionsTableAcceptsEveryKind,
  sqliteActionsWidenStatements,
  sqliteActivityRecoveryStatements,
} from "./activity-log-schema.js";
import {
  activityProjectSummarySchema,
  activitySummaryTotalsSchema,
  buildSummaryStatements,
  activityCountRowSchema,
  activityPersonRowSchema,
  activitySqlRowSchema,
  assembleActivityFacets,
  assembleActivityPage,
  buildActivityFacetStatements,
  buildListActivityStatement,
  buildNewestRepliesStatement,
  snapshotThreadIds,
  type ActivityStatement,
} from "./activity-sql.js";
import {
  sqliteAccessTableStatements,
  sqliteProjectAccessColumns,
  sqliteShareLinkTableStatements,
} from "./access-schema.js";
import {requiredSqliteSchemaVersion} from "./sqlite-schema.js";
import type {
  ListPublicLinks,
  PublicLinkInventoryPage,
} from "../application/public-link-administration.js";
import {
  publicLinkInventoryRowSchema,
  publicLinkPageFromRows,
} from "./public-link-inventory-row.js";
import {
  GitHistoryLeaseLost,
  gitHistoryJobId,
  gitHistoryJobKinds,
  gitHistoryCopyPolicyDigest,
  type GitHistoryBudgetReservation,
  type GitHistoryJob,
  type GitHistoryMapping,
  type GitHistoryMirrorStore,
  type GitRepositoryCoordinates,
} from "../git-history/git-history-mirror.js";
import {
  defaultGitHistoryMaximumCopiedFiles,
  type GitHistoryLimits,
} from "../git-history/git-history-capability.js";
import type {LibraryDatesRequest, LibraryDatesStore, LibraryPageDates} from "../core/library.js";
import {
  libraryDatesParameter,
  mergeLibraryDates,
  sqliteLibraryCommentDatesSql,
  sqliteLibraryManifestDatesSql,
} from "./library-dates-sqlite.js";

const accessSettingSchema = z.enum([
  accessSettings.accountRequired,
  accessSettings.publicLink,
]);
const dispositionSchema = z.enum([
  fileDispositions.attachment,
  fileDispositions.inline,
]);
const uploadStatusSchema = z.enum([
  uploadStatuses.committed,
  uploadStatuses.open,
]);
const routingModeSchema = z.enum([routingModes.static, routingModes.spa]);
const versionStateSchema = z.enum(versionStates);
const preparationStateSchema = z.enum([
  preparationStates.claimed,
  preparationStates.none,
  preparationStates.prepared,
]);
const nonnegativeIntegerSchema = z.number().int().nonnegative();
const artifactActionKindSchema = z.enum([
  artifactActionKinds.candidatePromote,
  artifactActionKinds.candidateReject,
  artifactActionKinds.candidateStage,
  artifactActionKinds.capture,
  artifactActionKinds.changeAccess,
  artifactActionKinds.changeTags,
  artifactActionKinds.rename,
  artifactActionKinds.commentCreate,
  artifactActionKinds.commentDelete,
  artifactActionKinds.commentReopen,
  artifactActionKinds.commentReply,
  artifactActionKinds.commentResolve,
  artifactActionKinds.commentUpdate,
  artifactActionKinds.delete,
  artifactActionKinds.link,
  artifactActionKinds.publish,
  artifactActionKinds.relink,
  artifactActionKinds.restore,
]);
const sourceFreshnessSchema = z.enum([
  sourceFreshnessStates.inSync,
  sourceFreshnessStates.missing,
  sourceFreshnessStates.modified,
  sourceFreshnessStates.unreadable,
]);
const sourceBindingRowSchema = z.object({
  artifactId: z.string(),
  fingerprint: z.string(),
  freshness: sourceFreshnessSchema,
  lastVerifiedAt: z.string(),
  path: z.string(),
  projectId: z.string(),
});
const publishedRowSchema = z.object({
  accessSetting: accessSettingSchema,
  artifactCreatedAt: z.string(),
  artifactDeletedAt: z.string().nullable(),
  artifactId: z.string(),
  artifactName: z.string(),
  baseVersionId: z.string().nullable(),
  contentToken: z.string(),
  currentVersionId: z.string(),
  entryPath: z.string(),
  manifestDigest: z.string(),
  publisherPrincipalId: z.string(),
  projectId: z.string(),
  routingMode: routingModeSchema,
  versionCreatedAt: z.string(),
  versionId: z.string(),
  versionNumber: z.number().int().positive(),
  versionState: versionStateSchema,
});
const contentBootstrapRowSchema = z.object({
  artifactId: z.string(),
  contentToken: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  principalId: z.string(),
  projectId: z.string(),
  tokenDigest: z.string(),
  versionId: z.string(),
});
const contentSessionRowSchema = contentBootstrapRowSchema;
const idempotencyRowSchema = z.object({
  accessSetting: accessSettingSchema.nullable(),
  artifactId: z.string(),
  inputDigest: z.string(),
  operation: z.enum([
    "change_access",
    "change_tags",
    "rename",
    "delete",
    "publish",
    "restore",
    "promote",
    "reject",
  ]),
  tagsJson: z.string().nullable(),
  versionId: z.string(),
});
const artifactActionRowSchema = z.object({
  action: artifactActionKindSchema,
  artifactId: z.string(),
  authorizedByPrincipalId: z.string().nullable(),
  createdAt: z.string(),
  id: z.string(),
  idempotencyKey: z.string(),
  principalId: z.string(),
  projectId: z.string(),
  versionId: z.string(),
});
const artifactRowSchema = z.object({
  accessSetting: accessSettingSchema,
  createdAt: z.string(),
  currentVersionId: z.string(),
  deletedAt: z.string().nullable(),
  id: z.string(),
  name: z.string(),
  projectId: z.string(),
});
const artifactListRowSchema = artifactRowSchema.extend({
  commentCount: z.number().int().nonnegative(),
  versionCount: z.number().int().positive(),
});
const artifactTagRowSchema = z.object({
  artifactId: z.string(),
  tag: z.string(),
});
const versionRowSchema = z.object({
  artifactId: z.string(),
  baseVersionId: z.string().nullable(),
  contentToken: z.string(),
  createdAt: z.string(),
  entryPath: z.string(),
  id: z.string(),
  manifestDigest: z.string(),
  number: z.number().int().positive(),
  publisherPrincipalId: z.string(),
  projectId: z.string(),
  routingMode: routingModeSchema,
  state: versionStateSchema,
});
const storedManifestEntryRowSchema = z.object({
  disposition: dispositionSchema,
  mediaType: z.string(),
  path: z.string(),
  sha256: z.string(),
  size: z.number().int().nonnegative(),
});
const versionContentRowSchema = z.object({
  accessSetting: accessSettingSchema,
  artifactId: z.string(),
  contentToken: z.string(),
  disposition: dispositionSchema,
  isCurrent: z.union([z.literal(0), z.literal(1)]).transform((value) => value === 1),
  mediaType: z.string(),
  path: z.string(),
  projectId: z.string(),
  sha256: z.string(),
  size: z.number().int().nonnegative(),
  versionId: z.string(),
});
const stagedUploadBaseRowSchema = z.object({
  createdAt: z.string(),
  entryPath: z.string(),
  expiresAt: z.string(),
  id: z.string(),
  idempotencyKey: z.string().nullable(),
  manifestDigest: z.string(),
  preparedAt: z.string().nullable(),
  preparationAttempts: nonnegativeIntegerSchema,
  preparationLeaseExpiresAt: z.string().nullable(),
  preparationState: preparationStateSchema,
  principalId: z.string(),
  projectId: z.string(),
  routingMode: routingModeSchema,
});
const stagedUploadRowSchema = z.discriminatedUnion("status", [
  stagedUploadBaseRowSchema.extend({
    committedVersionId: z.null(),
    status: z.literal(uploadStatuses.open),
  }),
  stagedUploadBaseRowSchema.extend({
    committedVersionId: z.string(),
    status: z.literal(uploadStatuses.committed),
  }),
]);
const stagedUploadFileRowSchema = z.object({
  disposition: dispositionSchema,
  installedAt: z.string().nullable(),
  mediaType: z.string(),
  path: z.string(),
  sha256: z.string(),
  size: z.number().int().nonnegative(),
  storageToken: z.string(),
  uploadedAt: z.string().nullable(),
});
const stagedUploadFileSlotHeaderSchema = z.object({
  expiresAt: z.string(),
  status: uploadStatusSchema,
});
const expiredStagedUploadRowSchema = z.object({
  id: z.string(),
  storageToken: z.string(),
});
const stagedUploadCommitRowSchema = z.object({
  expiresAt: z.string(),
  fileCount: z.number().int().nonnegative(),
  installedCount: z.number().int().nonnegative(),
  manifestDigest: z.string(),
  preparationState: z.string(),
  readyCount: z.number().int().nonnegative(),
  status: uploadStatusSchema,
});
const projectRowSchema = z.object({
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  id: z.string(),
  installationId: z.string(),
  name: z.string(),
});
const projectGitHistorySettingRowSchema = z.object({
  enabled: z.union([z.literal(0), z.literal(1)]).transform((value) => value === 1),
  projectId: z.string(),
  updatedAt: z.string(),
  updatedByPrincipalId: z.string(),
});
const projectGitHistoryEstimateRowSchema = z.object({
  estimatedCopiedBytes: z.number().int().nonnegative(),
  estimatedPointerBytes: z.number().int().nonnegative(),
  repositories: z.number().int().nonnegative(),
  versions: z.number().int().nonnegative(),
});
const projectGitHistoryProgressRowSchema = z.object({
  budgetLimitedJobs: z.number().int().nonnegative(),
  mappedVersions: z.number().int().nonnegative(),
  pendingJobs: z.number().int().nonnegative(),
  unmappedVersions: z.number().int().nonnegative(),
});
const gitHistoryRepositoryRowSchema = z.object({
  artifactId: z.string(),
  defaultBranch: z.literal("main"),
  projectId: z.string(),
  provider: z.literal("cloudflare-artifacts"),
  remoteUrl: z.string(),
  repositoryName: z.string(),
  status: z.enum(["provisioned", "deleting", "deleted"]),
});
const gitHistoryPurgePlanRowSchema = z.object({
  alreadyDeletedRepositories: z.number().int().nonnegative(),
  enabledProjects: z.number().int().nonnegative(),
  logicalCopiedBytes: z.number().int().nonnegative(),
  repositories: z.number().int().nonnegative(),
  repositoriesToDelete: z.number().int().nonnegative(),
});
const gitHistoryJobRowSchema = z.object({
  artifactId: z.string(),
  attempts: z.number().int().nonnegative(),
  fileCopyBytes: z.number().int().nonnegative().nullable(),
  id: z.string(),
  kind: z.enum([gitHistoryJobKinds.deleteRepository, gitHistoryJobKinds.mirrorVersion]),
  maximumCopiedFiles: z.number().int().positive().nullable(),
  projectId: z.string(),
  storageBudgetBytes: z.number().int().nonnegative().nullable(),
  versionCopyBytes: z.number().int().nonnegative().nullable(),
  versionId: z.string().nullable(),
}).transform((row): GitHistoryJob => ({
  artifactId: row.artifactId,
  attempts: row.attempts,
  id: row.id,
  kind: row.kind,
  limits: row.fileCopyBytes === null || row.versionCopyBytes === null ||
      row.maximumCopiedFiles === null
    ? null
    : {
      fileCopyBytes: row.fileCopyBytes,
      maximumCopiedFiles: row.maximumCopiedFiles,
      storageBudgetBytes: row.storageBudgetBytes,
      versionCopyBytes: row.versionCopyBytes,
    },
  projectId: row.projectId,
  versionId: row.versionId,
}));
const gitHistoryMappingRowSchema = z.object({
  artifactId: z.string(),
  commitId: z.string(),
  copiedBytes: z.number().int().nonnegative(),
  projectId: z.string(),
  repositoryName: z.string(),
  versionId: z.string(),
});
const commentPrincipalKindSchema = z.enum([
  principalKinds.human,
  principalKinds.service,
]);
const commentThreadStateSchema = z.enum([
  commentThreadStates.open,
  commentThreadStates.resolved,
]);
const commentThreadRowSchema = z.object({
  anchorJson: z.string().nullable(),
  artifactId: z.string(),
  authorAuthorizedByPrincipalId: z.string().nullable(),
  authorDisplayName: z.string(),
  authorPrincipalId: z.string(),
  authorPrincipalKind: commentPrincipalKindSchema,
  body: z.string(),
  createdAt: z.string(),
  id: z.string(),
  installationId: z.string(),
  path: z.string().nullable(),
  projectId: z.string(),
  replyCount: z.number().int().nonnegative(),
  resolvedAt: z.string().nullable(),
  resolvedByAuthorizedByPrincipalId: z.string().nullable(),
  resolvedByDisplayName: z.string().nullable(),
  resolvedByPrincipalId: z.string().nullable(),
  resolvedByPrincipalKind: commentPrincipalKindSchema.nullable(),
  state: commentThreadStateSchema,
  updatedAt: z.string(),
  versionId: z.string(),
});
const commentReplyRowSchema = z.object({
  authorAuthorizedByPrincipalId: z.string().nullable(),
  authorDisplayName: z.string(),
  authorPrincipalId: z.string(),
  authorPrincipalKind: commentPrincipalKindSchema,
  body: z.string(),
  createdAt: z.string(),
  id: z.string(),
  projectId: z.string(),
  threadId: z.string(),
  updatedAt: z.string(),
});

const agentBeaconStateSchema = z.enum([
  agentBeaconStates.idle,
  agentBeaconStates.replying,
  agentBeaconStates.thinking,
]);
const registeredAgentRowSchema = z.object({
  activityAt: z.string().nullable(),
  activityState: agentBeaconStateSchema.nullable(),
  agentSessionId: z.string().nullable(),
  capabilitiesJson: z.string().nullable(),
  connectionKey: z.string(),
  createdAt: z.string(),
  displayName: z.string(),
  id: z.string(),
  installationId: z.string(),
  kind: z.string(),
  lastSeenAt: z.string(),
  principalId: z.string(),
  workingDirectory: z.string(),
}).transform(({capabilitiesJson, ...agent}) => ({
  ...agent,
  capabilities: parseStoredAgentCapabilities(capabilitiesJson),
}));
const agentDispatchStateSchema = z.enum([
  agentDispatchStates.addressed,
  agentDispatchStates.canceled,
  agentDispatchStates.claimed,
  agentDispatchStates.delivered,
  agentDispatchStates.failed,
  agentDispatchStates.queued,
]);
const agentDispatchRowSchema = z.object({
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
  installationId: z.string(),
  leaseExpiresAt: z.string().nullable(),
  note: z.string().nullable(),
  projectId: z.string(),
  senderAuthorizedByPrincipalId: z.string().nullable(),
  senderDisplayName: z.string(),
  senderPrincipalId: z.string(),
  senderPrincipalKind: commentPrincipalKindSchema,
  state: agentDispatchStateSchema,
  threadIdsJson: z.string(),
  updatedAt: z.string(),
});
const dispatchThreadCheckRowSchema = z.object({
  dispatchId: z.string().nullable(),
  id: z.string(),
  state: commentThreadStateSchema,
});
const threadIdsSchema = z.array(z.string());
const countRowSchema = z.object({resolvedCount: z.number().int().nonnegative()});
const latestDispatchTransitionRowSchema = z.object({
  latestAt: z.string().nullable(),
});
const workingDispatchCandidateRowSchema = z.object({
  id: z.string(),
  threadIdsJson: z.string(),
});
const clearableThreadRowSchema = z.object({
  dispatchState: agentDispatchStateSchema.nullable(),
  id: z.string(),
  versionId: z.string(),
});

interface PageResult<Item> {
  readonly items: readonly Item[];
  readonly nextCursor: PageCursor | null;
}

export class SqliteArtifactRepository implements
  ActivityLog,
  AgentDispatchRepository,
  ArtifactRepository,
  CommentRepository,
  ContentSessionRepository,
  GitHistoryMirrorStore,
  LibraryDatesStore,
  ReviewSetStore,
  ProjectRepository,
  SourceBindingRepository,
  StagedUploadRepository
{
  readonly #database: DatabaseSync;
  reviewHeads(principalId: string) {
    return Promise.resolve(reviewRows.parse(this.#database.prepare(sqliteReviewHeads).all(this.#installationId, principalId)));
  }

  reviewAt(id: string, revision = 0) {
    return Promise.resolve(reviewRows.parse(this.#database.prepare(sqliteSelectReview).all(this.#installationId, id, revision))[0] ?? null);
  }

  appendReview(record: ReviewRevision) {
    const inserted = this.#database.prepare(sqliteInsertReview).all(...reviewParameters(this.#installationId, record));
    return Promise.resolve(inserted.length === 1);
  }

  readonly #installationId: string;

  constructor(databasePath: string, installationId = "local") {
    this.#installationId = installationId;
    this.#database = new DatabaseSync(databasePath, {
      allowExtension: false,
      enableForeignKeyConstraints: true,
      timeout: 5_000,
    });
    this.#database.enableDefensive(true);
    this.#database.exec("PRAGMA journal_mode = WAL;");
    this.#database.exec("PRAGMA synchronous = FULL;");
    this.#migrate(installationId);
  }

  createProject(command: CreateProject): Promise<ProjectRecord> {
    return Promise.resolve().then(() => {
      try {
        this.#transaction(() => {
          this.#database.prepare(`
            INSERT INTO projects (id, installation_id, name, created_at, archived_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(
            command.id,
            this.#installationId,
            command.name,
            command.createdAt,
            command.archivedAt,
          );
          this.#insertAction(attributedInsert(command.attribution, {
            action: "project_create",
            createdAt: command.createdAt,
            detail: {subjectName: command.name},
            idempotencyKey: `project_create:${command.id}`,
            projectId: command.id,
            subjectId: command.id,
          }));
        });
      } catch (cause) {
        if (isSqliteConstraint(cause)) {
          throw new ProjectConflict({message: "The project identity is already in use."});
        }
        throw cause;
      }
      return this.#readProject(command.id);
    });
  }

  findProject(projectId: string): Promise<ProjectRecord | null> {
    return Promise.resolve().then(() => this.#readProjectOrNull(projectId));
  }

  listProjects(): Promise<readonly ProjectRecord[]> {
    return Promise.resolve().then(() => projectRowSchema.array().parse(
      this.#database.prepare(`
        SELECT id, installation_id AS installationId, name,
          created_at AS createdAt, archived_at AS archivedAt
        FROM projects
        ORDER BY created_at, id
      `).all(),
    ));
  }

  readProjectGitHistorySetting(
    projectId: string,
  ): Promise<StoredProjectGitHistorySetting | null> {
    return Promise.resolve().then(() => projectGitHistorySettingRowSchema.nullable().parse(
      this.#database.prepare(`
        SELECT project_id AS projectId, enabled,
          updated_by_principal_id AS updatedByPrincipalId,
          updated_at AS updatedAt
        FROM git_history_project_settings
        WHERE installation_id = ? AND project_id = ?
      `).get(this.#installationId, projectId) ?? null,
    ));
  }

  readProjectGitHistoryProgress(
    projectId: string,
  ): Promise<ProjectGitHistoryProgress> {
    return Promise.resolve().then(() => projectGitHistoryProgressRowSchema.parse(
      this.#database.prepare(`
        SELECT
          (SELECT COUNT(*)
            FROM versions version
            JOIN artifacts artifact
              ON artifact.project_id = version.project_id
              AND artifact.id = version.artifact_id
            JOIN git_history_mappings mapping
              ON mapping.installation_id = ?
              AND mapping.project_id = version.project_id
              AND mapping.artifact_id = version.artifact_id
              AND mapping.version_id = version.id
              AND mapping.status = 'recorded'
            WHERE version.project_id = ? AND artifact.deleted_at IS NULL
              AND ${acceptedVersionSql("version")}
          ) AS mappedVersions,
          (SELECT COUNT(*)
            FROM versions version
            JOIN artifacts artifact
              ON artifact.project_id = version.project_id
              AND artifact.id = version.artifact_id
            LEFT JOIN git_history_mappings mapping
              ON mapping.installation_id = ?
              AND mapping.project_id = version.project_id
              AND mapping.artifact_id = version.artifact_id
              AND mapping.version_id = version.id
              AND mapping.status = 'recorded'
            WHERE version.project_id = ? AND artifact.deleted_at IS NULL
              AND mapping.version_id IS NULL
              AND ${acceptedVersionSql("version")}
          ) AS unmappedVersions,
          (SELECT COUNT(*) FROM git_history_jobs
            WHERE installation_id = ? AND project_id = ?
              AND kind = 'mirror-version' AND state IN ('queued', 'claimed')
          ) AS pendingJobs,
          (SELECT COUNT(*) FROM git_history_jobs
            WHERE installation_id = ? AND project_id = ?
              AND kind = 'mirror-version' AND state = 'queued'
              AND last_error = 'budget_limited'
          ) AS budgetLimitedJobs
      `).get(
        this.#installationId,
        projectId,
        this.#installationId,
        projectId,
        this.#installationId,
        projectId,
        this.#installationId,
        projectId,
      ),
    ));
  }

  estimateProjectGitHistory(
    projectId: string,
    limits: {readonly fileCopyBytes: number; readonly versionCopyBytes: number},
  ): Promise<{
    readonly estimatedCopiedBytes: number;
    readonly estimatedPointerBytes: number;
    readonly repositories: number;
    readonly versions: number;
  }> {
    return Promise.resolve().then(() => projectGitHistoryEstimateRowSchema.parse(
      this.#database.prepare(`
        WITH active_versions AS (
          SELECT version.id
          FROM versions version
          JOIN artifacts artifact ON artifact.id = version.artifact_id
          WHERE version.project_id = ?
            AND artifact.project_id = ?
            AND artifact.deleted_at IS NULL
            AND ${acceptedVersionSql("version")}
        ), version_totals AS (
          SELECT active.id,
            COALESCE(SUM(entry.size), 0) AS totalBytes,
            COALESCE(SUM(CASE
              WHEN entry.size <= ? THEN entry.size ELSE 0
            END), 0) AS eligibleBytes
          FROM active_versions active
          LEFT JOIN manifest_entries entry ON entry.version_id = active.id
          GROUP BY active.id
        )
        SELECT
          (SELECT COUNT(*) FROM artifacts
            WHERE project_id = ? AND deleted_at IS NULL) AS repositories,
          (SELECT COUNT(*) FROM active_versions) AS versions,
          COALESCE(SUM(CASE
            WHEN eligibleBytes > ? THEN ? ELSE eligibleBytes
          END), 0) AS estimatedCopiedBytes,
          COALESCE(SUM(totalBytes - CASE
            WHEN eligibleBytes > ? THEN ? ELSE eligibleBytes
          END), 0) AS estimatedPointerBytes
        FROM version_totals
      `).get(
        projectId,
        projectId,
        limits.fileCopyBytes,
        projectId,
        limits.versionCopyBytes,
        limits.versionCopyBytes,
        limits.versionCopyBytes,
        limits.versionCopyBytes,
      ),
    ));
  }

  storeProjectGitHistorySetting(
    setting: StoreProjectGitHistorySetting,
  ): Promise<StoredProjectGitHistorySetting> {
    return Promise.resolve().then(() => this.#transaction(() => {
      this.#database.prepare(`
        INSERT INTO git_history_project_settings (
          project_id, installation_id, enabled,
          file_copy_limit_bytes, version_copy_limit_bytes,
          maximum_copied_files, storage_budget_bytes,
          updated_by_principal_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          enabled = excluded.enabled,
          file_copy_limit_bytes = excluded.file_copy_limit_bytes,
          version_copy_limit_bytes = excluded.version_copy_limit_bytes,
          maximum_copied_files = excluded.maximum_copied_files,
          storage_budget_bytes = excluded.storage_budget_bytes,
          updated_by_principal_id = excluded.updated_by_principal_id,
          updated_at = excluded.updated_at
        WHERE installation_id = excluded.installation_id
      `).run(
        setting.projectId,
        this.#installationId,
        setting.enabled ? 1 : 0,
        setting.limits.fileCopyBytes,
        setting.limits.versionCopyBytes,
        defaultGitHistoryMaximumCopiedFiles,
        setting.limits.storageBudgetBytes,
        setting.updatedByPrincipalId,
        setting.updatedAt,
      );
      const stored = this.#database.prepare(`
        SELECT project_id AS projectId, enabled,
          updated_by_principal_id AS updatedByPrincipalId,
          updated_at AS updatedAt
        FROM git_history_project_settings
        WHERE installation_id = ? AND project_id = ?
      `).get(this.#installationId, setting.projectId);
      return projectGitHistorySettingRowSchema.parse(stored);
    }));
  }

  claimGitHistoryJob(
    now: string,
    leaseExpiresAt: string,
  ): Promise<GitHistoryJob | null> {
    return Promise.resolve().then(() => this.#transaction(() => {
      const missing = z.array(z.object({
        artifactId: z.string(),
        fileCopyBytes: z.number().int().nonnegative(),
        maximumCopiedFiles: z.number().int().positive(),
        projectId: z.string(),
        storageBudgetBytes: z.number().int().nonnegative().nullable(),
        versionCopyBytes: z.number().int().nonnegative(),
        versionId: z.string(),
      })).parse(this.#database.prepare(`
        SELECT candidate.artifactId, candidate.fileCopyBytes,
          candidate.maximumCopiedFiles, candidate.projectId,
          candidate.storageBudgetBytes, candidate.versionCopyBytes,
          candidate.versionId
        FROM (
          SELECT version.artifact_id AS artifactId,
            setting.file_copy_limit_bytes AS fileCopyBytes,
            setting.maximum_copied_files AS maximumCopiedFiles,
            version.project_id AS projectId,
            setting.storage_budget_bytes AS storageBudgetBytes,
            setting.version_copy_limit_bytes AS versionCopyBytes,
            version.id AS versionId, version.created_at AS createdAt,
            queued.id AS existingJobId,
            ROW_NUMBER() OVER (
              PARTITION BY version.artifact_id ORDER BY version.number
            ) AS artifactRank
          FROM versions version
          JOIN artifacts artifact ON artifact.id = version.artifact_id
            AND artifact.project_id = version.project_id
          JOIN git_history_project_settings setting
            ON setting.project_id = version.project_id
            AND setting.installation_id = ? AND setting.enabled = 1
          LEFT JOIN git_history_mappings mapping
            ON mapping.installation_id = setting.installation_id
            AND mapping.project_id = version.project_id
            AND mapping.artifact_id = version.artifact_id
            AND mapping.version_id = version.id AND mapping.status = 'recorded'
          LEFT JOIN git_history_jobs queued
            ON queued.installation_id = setting.installation_id
            AND queued.version_id = version.id
          WHERE artifact.deleted_at IS NULL AND mapping.version_id IS NULL
            AND ${acceptedVersionSql("version")}
        ) candidate
        WHERE candidate.artifactRank = 1 AND candidate.existingJobId IS NULL
        ORDER BY candidate.createdAt, candidate.versionId LIMIT 32
      `).all(this.#installationId));
      for (const version of missing) {
        this.#insertMirrorJob(
          version.projectId,
          version.artifactId,
          version.versionId,
          now,
          {
            fileCopyBytes: version.fileCopyBytes,
            logicalCopiedBytes: 0,
            logicalReservedBytes: 0,
            storageBudgetBytes: version.storageBudgetBytes,
            versionCopyBytes: version.versionCopyBytes,
          },
          version.maximumCopiedFiles,
        );
      }
      this.#database.prepare(`
        UPDATE git_history_jobs
        SET storage_budget_bytes = (
          SELECT setting.storage_budget_bytes
          FROM git_history_project_settings setting
          WHERE setting.installation_id = git_history_jobs.installation_id
            AND setting.project_id = git_history_jobs.project_id
        ), last_error = NULL, available_at = ?, updated_at = ?
        WHERE id IN (
          SELECT job.id FROM git_history_jobs job
          JOIN git_history_project_settings setting
            ON setting.installation_id = job.installation_id
            AND setting.project_id = job.project_id
          WHERE job.installation_id = ? AND setting.enabled = 1
            AND job.kind = 'mirror-version' AND job.state = 'queued'
            AND job.last_error = 'budget_limited'
            AND job.storage_budget_bytes IS NOT setting.storage_budget_bytes
          ORDER BY job.created_at, job.id LIMIT 32
        )
      `).run(now, now, this.#installationId);
      this.#database.prepare(`
        UPDATE git_history_jobs SET state = 'queued', lease_expires_at = NULL,
          available_at = ?, updated_at = ?
        WHERE installation_id = ? AND state = 'claimed'
          AND lease_expires_at <= ?
      `).run(now, now, this.#installationId, now);
      const row = this.#database.prepare(`
        SELECT job.id, job.project_id AS projectId,
          job.artifact_id AS artifactId, job.version_id AS versionId,
          job.kind, job.attempts,
          job.file_copy_limit_bytes AS fileCopyBytes,
          job.version_copy_limit_bytes AS versionCopyBytes,
          job.maximum_copied_files AS maximumCopiedFiles,
          job.storage_budget_bytes AS storageBudgetBytes
        FROM git_history_jobs job
        LEFT JOIN versions version ON version.id = job.version_id
        LEFT JOIN git_history_project_settings setting
          ON setting.installation_id = job.installation_id
          AND setting.project_id = job.project_id
        WHERE job.installation_id = ? AND job.state = 'queued'
          AND job.available_at <= ?
          AND (job.kind = 'delete-repository' OR setting.enabled = 1)
          AND (job.kind = 'delete-repository' OR ${acceptedVersionSql("version")})
          AND NOT EXISTS (
            SELECT 1 FROM git_history_jobs claimed
            WHERE claimed.installation_id = job.installation_id
              AND claimed.artifact_id = job.artifact_id
              AND claimed.state = 'claimed'
          )
          AND (job.kind = 'delete-repository' OR NOT EXISTS (
            SELECT 1 FROM versions predecessor
            LEFT JOIN git_history_mappings mapped
              ON mapped.installation_id = job.installation_id
              AND mapped.project_id = predecessor.project_id
              AND mapped.artifact_id = predecessor.artifact_id
              AND mapped.version_id = predecessor.id
              AND mapped.status = 'recorded'
            WHERE predecessor.project_id = job.project_id
              AND predecessor.artifact_id = job.artifact_id
              AND predecessor.number < version.number
              AND ${acceptedVersionSql("predecessor")}
              AND mapped.version_id IS NULL
          ))
        ORDER BY job.created_at, version.number, job.id LIMIT 1
      `).get(this.#installationId, now);
      const parsed = gitHistoryJobRowSchema.nullable().parse(row ?? null);
      if (parsed === null) return null;
      const claimed = this.#database.prepare(`
        UPDATE git_history_jobs SET state = 'claimed', attempts = attempts + 1,
          lease_expires_at = ?, updated_at = ?
        WHERE installation_id = ? AND id = ? AND state = 'queued'
      `).run(leaseExpiresAt, now, this.#installationId, parsed.id);
      return claimed.changes === 1 ? {...parsed, attempts: parsed.attempts + 1} : null;
    }));
  }

  findGitHistoryRepository(
    projectId: string,
    artifactId: string,
  ): Promise<GitRepositoryCoordinates | null> {
    return Promise.resolve().then(() => gitHistoryRepositoryRowSchema.nullable().parse(
      this.#database.prepare(`
        SELECT project_id AS projectId, artifact_id AS artifactId,
          provider, repository_name AS repositoryName,
          remote_url AS remoteUrl, default_branch AS defaultBranch, status
        FROM git_history_repositories
        WHERE installation_id = ? AND project_id = ? AND artifact_id = ?
      `).get(this.#installationId, projectId, artifactId) ?? null,
    ));
  }

  recordGitHistoryRepository(
    job: GitHistoryJob,
    coordinates: GitRepositoryCoordinates,
    recordedAt: string,
  ): Promise<GitRepositoryCoordinates> {
    return Promise.resolve().then(() => this.#transaction(() => {
      this.#assertGitHistoryClaim(job, recordedAt);
      const deleted = z.object({deletedAt: z.string().nullable()}).parse(
        this.#database.prepare(`
          SELECT deleted_at AS deletedAt FROM artifacts
          WHERE project_id = ? AND id = ?
        `).get(coordinates.projectId, coordinates.artifactId),
      ).deletedAt !== null;
      this.#database.prepare(`
        INSERT INTO git_history_repositories (
          installation_id, project_id, artifact_id, provider,
          repository_name, remote_url, default_branch, status,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(artifact_id) DO NOTHING
      `).run(
        this.#installationId,
        coordinates.projectId,
        coordinates.artifactId,
        coordinates.provider,
        coordinates.repositoryName,
        coordinates.remoteUrl,
        coordinates.defaultBranch,
        deleted ? "deleting" : "provisioned",
        recordedAt,
        recordedAt,
      );
      if (deleted) {
        this.#queueGitHistoryDeletionIfPresent(
          coordinates.projectId,
          coordinates.artifactId,
          recordedAt,
        );
      }
      const stored = this.#database.prepare(`
        SELECT project_id AS projectId, artifact_id AS artifactId,
          provider, repository_name AS repositoryName,
          remote_url AS remoteUrl, default_branch AS defaultBranch, status
        FROM git_history_repositories
        WHERE installation_id = ? AND project_id = ? AND artifact_id = ?
      `).get(this.#installationId, coordinates.projectId, coordinates.artifactId);
      const parsed = gitHistoryRepositoryRowSchema.parse(stored);
      if (
        parsed.repositoryName !== coordinates.repositoryName ||
        parsed.remoteUrl !== coordinates.remoteUrl
      ) {
        throw new Error("Git history repository coordinates changed during creation.");
      }
      return parsed;
    }));
  }

  findGitHistoryMapping(
    projectId: string,
    artifactId: string,
    versionId: string,
  ): Promise<GitHistoryMapping | null> {
    return Promise.resolve().then(() => gitHistoryMappingRowSchema.nullable().parse(
      this.#database.prepare(`
        SELECT project_id AS projectId, artifact_id AS artifactId,
          version_id AS versionId, repository_name AS repositoryName,
          commit_id AS commitId, copied_bytes AS copiedBytes
        FROM git_history_mappings
        WHERE installation_id = ? AND project_id = ?
          AND artifact_id = ? AND version_id = ? AND status = 'recorded'
      `).get(this.#installationId, projectId, artifactId, versionId) ?? null,
    ));
  }

  findGitHistoryPredecessorMapping(
    projectId: string,
    artifactId: string,
    beforeVersionNumber: number,
  ): Promise<GitHistoryMapping | null> {
    return Promise.resolve().then(() => gitHistoryMappingRowSchema.nullable().parse(
      this.#database.prepare(`
        SELECT mapping.project_id AS projectId,
          mapping.artifact_id AS artifactId,
          mapping.version_id AS versionId,
          mapping.repository_name AS repositoryName,
          mapping.commit_id AS commitId,
          mapping.copied_bytes AS copiedBytes
        FROM versions version
        JOIN git_history_mappings mapping
          ON mapping.installation_id = ?
          AND mapping.project_id = version.project_id
          AND mapping.artifact_id = version.artifact_id
          AND mapping.version_id = version.id
          AND mapping.status = 'recorded'
        WHERE version.project_id = ? AND version.artifact_id = ?
          AND version.number = (
            SELECT MAX(previous.number) FROM versions previous
            WHERE previous.project_id = version.project_id
              AND previous.artifact_id = version.artifact_id
              AND previous.number < ?
              AND ${acceptedVersionSql("previous")}
          )
      `).get(this.#installationId, projectId, artifactId, beforeVersionNumber) ?? null,
    ));
  }

  reserveGitHistoryBudget(
    job: GitHistoryJob,
    logicalBytes: number,
    storageBudgetBytes: number | null,
    updatedAt: string,
  ): Promise<GitHistoryBudgetReservation> {
    return Promise.resolve().then(() => this.#transaction(() => {
      this.#assertGitHistoryClaim(job, updatedAt);
      const existing = z.object({state: z.string()}).nullable().parse(
        this.#database.prepare(`
          SELECT state FROM git_history_budget_reservations
          WHERE installation_id = ? AND job_id = ?
        `).get(this.#installationId, job.id) ?? null,
      );
      if (existing !== null) return {_tag: "AlreadyReserved"} as const;
      if (storageBudgetBytes !== null) {
        const used = z.object({logicalBytes: z.number().int().nonnegative()}).parse(
          this.#database.prepare(`
            SELECT COALESCE(SUM(logical_bytes), 0) AS logicalBytes
            FROM git_history_budget_reservations
            WHERE installation_id = ? AND state IN ('reserved', 'committed')
          `).get(this.#installationId),
        ).logicalBytes;
        if (used + logicalBytes > storageBudgetBytes) {
          return {_tag: "BudgetLimited"} as const;
        }
      }
      this.#database.prepare(`
        INSERT INTO git_history_budget_reservations (
          job_id, installation_id, logical_bytes, state, updated_at
        ) VALUES (?, ?, ?, 'reserved', ?)
      `).run(job.id, this.#installationId, logicalBytes, updatedAt);
      return {_tag: "Reserved"} as const;
    }));
  }

  completeGitHistoryMirror(
    job: GitHistoryJob,
    mapping: GitHistoryMapping,
    completedAt: string,
  ): Promise<"mirrored" | "artifact-deleted"> {
    return Promise.resolve().then(() => this.#transaction(() => {
      this.#assertGitHistoryClaim(job, completedAt);
      const eligible = z.object({eligible: z.number().int()}).parse(
        this.#database.prepare(`
          SELECT EXISTS(
            SELECT 1 FROM artifacts artifact
            JOIN git_history_jobs job
              ON job.installation_id = ? AND job.id = ?
            WHERE artifact.project_id = ? AND artifact.id = ?
              AND artifact.deleted_at IS NULL AND job.state = 'claimed'
          ) AS eligible
        `).get(
          this.#installationId,
          job.id,
          mapping.projectId,
          mapping.artifactId,
        ),
      ).eligible === 1;
      if (!eligible) {
        this.#database.prepare(`
          UPDATE git_history_budget_reservations
          SET state = 'released', updated_at = ?
          WHERE installation_id = ? AND job_id = ? AND state = 'reserved'
        `).run(completedAt, this.#installationId, job.id);
        this.#database.prepare(`
          UPDATE git_history_jobs SET state = 'done', lease_expires_at = NULL,
            last_error = 'artifact_deleted', updated_at = ?
          WHERE installation_id = ? AND id = ?
        `).run(completedAt, this.#installationId, job.id);
        this.#queueGitHistoryDeletionIfPresent(
          mapping.projectId,
          mapping.artifactId,
          completedAt,
        );
        return "artifact-deleted" as const;
      }
      this.#database.prepare(`
        INSERT INTO git_history_mappings (
          installation_id, project_id, artifact_id, version_id,
          repository_name, commit_id, attempts, copied_bytes,
          status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'recorded', ?)
        ON CONFLICT(installation_id, project_id, artifact_id, version_id)
        DO NOTHING
      `).run(
        this.#installationId,
        mapping.projectId,
        mapping.artifactId,
        mapping.versionId,
        mapping.repositoryName,
        mapping.commitId,
        job.attempts,
        mapping.copiedBytes,
        completedAt,
      );
      this.#database.prepare(`
        UPDATE git_history_budget_reservations
        SET state = 'committed', updated_at = ?
        WHERE installation_id = ? AND job_id = ? AND state = 'reserved'
      `).run(completedAt, this.#installationId, job.id);
      this.#database.prepare(`
        UPDATE git_history_jobs SET state = 'done', lease_expires_at = NULL,
          last_error = NULL, updated_at = ?
        WHERE installation_id = ? AND id = ?
      `).run(completedAt, this.#installationId, job.id);
      return "mirrored" as const;
    }));
  }

  releaseGitHistoryJob(
    job: GitHistoryJob,
    classification: string,
    availableAt: string,
  ): Promise<void> {
    return Promise.resolve().then(() => {
      this.#database.prepare(`
        UPDATE git_history_jobs SET state = 'queued', lease_expires_at = NULL,
          last_error = ?, available_at = ?, updated_at = ?
        WHERE installation_id = ? AND id = ? AND state = 'claimed'
          AND attempts = ?
      `).run(
        classification,
        availableAt,
        availableAt,
        this.#installationId,
        job.id,
        job.attempts,
      );
      return undefined;
    });
  }

  renewGitHistoryJob(
    job: GitHistoryJob,
    now: string,
    leaseExpiresAt: string,
  ): Promise<boolean> {
    return Promise.resolve().then(() => this.#database.prepare(`
      UPDATE git_history_jobs SET lease_expires_at = ?, updated_at = ?
      WHERE installation_id = ? AND id = ? AND state = 'claimed'
        AND attempts = ? AND lease_expires_at > ?
    `).run(
      leaseExpiresAt,
      now,
      this.#installationId,
      job.id,
      job.attempts,
      now,
    ).changes === 1);
  }

  completeGitHistoryDeletion(
    job: GitHistoryJob,
    completedAt: string,
  ): Promise<void> {
    return Promise.resolve().then(() => this.#transaction(() => {
      this.#assertGitHistoryClaim(job, completedAt);
      this.#completeGitHistoryRepositoryRemoval(job.artifactId, completedAt);
      this.#database.prepare(`
        UPDATE git_history_jobs SET state = 'done', lease_expires_at = NULL,
          last_error = NULL, updated_at = ?
        WHERE installation_id = ? AND id = ?
      `).run(completedAt, this.#installationId, job.id);
    }));
  }

  readGitHistoryPurgePlan(): Promise<{
    readonly alreadyDeletedRepositories: number;
    readonly enabledProjects: number;
    readonly logicalCopiedBytes: number;
    readonly repositories: number;
    readonly repositoriesToDelete: number;
  }> {
    return Promise.resolve().then(() => gitHistoryPurgePlanRowSchema.parse(
      this.#database.prepare(`
        SELECT
          COUNT(*) AS repositories,
          COALESCE(SUM(CASE WHEN status = 'deleted' THEN 1 ELSE 0 END), 0)
            AS alreadyDeletedRepositories,
          COALESCE(SUM(CASE WHEN status <> 'deleted' THEN 1 ELSE 0 END), 0)
            AS repositoriesToDelete,
          COALESCE((SELECT SUM(copied_bytes) FROM git_history_mappings
            WHERE installation_id = ? AND status = 'recorded'), 0)
            AS logicalCopiedBytes,
          (SELECT COUNT(*) FROM git_history_project_settings
            WHERE installation_id = ? AND enabled = 1) AS enabledProjects
        FROM git_history_repositories
        WHERE installation_id = ?
      `).get(
        this.#installationId,
        this.#installationId,
        this.#installationId,
      ),
    ));
  }

  listGitHistoryRepositoriesForPurge(
    afterArtifactId: string | null,
    limit: number,
  ): Promise<readonly GitRepositoryCoordinates[]> {
    return Promise.resolve().then(() => gitHistoryRepositoryRowSchema.array().parse(
      this.#database.prepare(`
        SELECT artifact_id AS artifactId, default_branch AS defaultBranch,
          project_id AS projectId, provider, remote_url AS remoteUrl,
          repository_name AS repositoryName, status
        FROM git_history_repositories
        WHERE installation_id = ? AND status <> 'deleted'
          AND (? IS NULL OR artifact_id > ?)
        ORDER BY artifact_id
        LIMIT ?
      `).all(
        this.#installationId,
        afterArtifactId,
        afterArtifactId,
        limit,
      ),
    ));
  }

  completeGitHistoryPurge(
    coordinates: GitRepositoryCoordinates,
    completedAt: string,
  ): Promise<void> {
    return Promise.resolve().then(() => this.#transaction(() => {
      this.#completeGitHistoryRepositoryRemoval(
        coordinates.artifactId,
        completedAt,
      );
    }));
  }

  renameProject(command: RenameProject): Promise<ProjectRecord> {
    return Promise.resolve().then(() => {
      const result = this.#database.prepare(
        "UPDATE projects SET name = ? WHERE id = ?",
      ).run(command.name, command.projectId);
      if (result.changes !== 1) {
        throw new ProjectNotFound({message: "The project does not exist."});
      }
      return this.#readProject(command.projectId);
    });
  }

  setProjectArchive(command: SetProjectArchive): Promise<ProjectRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        // Only a real state change writes; repeating archive or unarchive is a no-op.
        const result = command.archivedAt === null
          ? this.#database.prepare(
            "UPDATE projects SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL",
          ).run(command.projectId)
          : this.#database.prepare(
            "UPDATE projects SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
          ).run(command.archivedAt, command.projectId);
        const project = this.#readProjectOrNull(command.projectId);
        if (project === null) {
          throw new ProjectNotFound({message: "The project does not exist."});
        }
        if (result.changes === 1) {
          const action = command.archivedAt === null ? "project_unarchive" : "project_archive";
          this.#insertAction(attributedInsert(command.attribution, {
            action,
            createdAt: command.changedAt,
            detail: {subjectName: project.name},
            idempotencyKey: `${action}:${command.projectId}:${command.changedAt}`,
            projectId: command.projectId,
            subjectId: command.projectId,
          }));
        }
        return project;
      }),
    );
  }

  libraryPageDates(requests: readonly LibraryDatesRequest[]): Promise<readonly LibraryPageDates[]> {
    if (requests.length === 0) return Promise.resolve([]);
    const parameter = libraryDatesParameter(requests);
    const manifestRows = z.array(z.object({
      artifactId: z.string(),
      changedAt: z.string(),
      createdAt: z.string(),
      path: z.string(),
    })).parse(this.#database.prepare(sqliteLibraryManifestDatesSql).all(parameter));
    const commentRows = z.array(z.object({
      artifactId: z.string(),
      commentedAt: z.string(),
  unresolvedCount: z.number().int().nonnegative(),
      path: z.string(),
    })).parse(this.#database.prepare(sqliteLibraryCommentDatesSql).all(parameter));
    return Promise.resolve(mergeLibraryDates(manifestRows, commentRows));
  }

  close(): void {
    this.#database.close();
  }

  assertPublicationSourceReady(
    source: PublicationSource,
    manifestDigest: string,
    commitTime: string,
  ): Promise<void> {
    return Promise.resolve().then(() => {
      this.#assertStagedUploadReady(source, manifestDigest, commitTime);
      return undefined;
    });
  }

  commitNewArtifact(command: CommitNewArtifact): Promise<PublishedVersion> {
    return Promise.resolve().then(() =>
      this.#transaction(() => this.#applyNewArtifactCommit(command, null)),
    );
  }

  /**
   * Create one linked artifact, its first captured version, and its source
   * binding in a single transaction.
   */
  commitLinkedArtifact(command: CommitLinkedArtifact): Promise<PublishedVersion> {
    return Promise.resolve().then(() =>
      this.#transaction(() =>
        this.#applyNewArtifactCommit(command, command.binding)
      ),
    );
  }

  commitVersion(command: CommitArtifactVersion): Promise<PublishedVersion> {
    return Promise.resolve().then(() =>
      this.#transaction(() => this.#applyVersionCommit(command, null)),
    );
  }

  /**
   * Commit one captured version through the ordinary publish path while the
   * same transaction refreshes the artifact's source binding.
   */
  commitCapturedVersion(
    command: CommitCapturedVersion,
  ): Promise<PublishedVersion> {
    return Promise.resolve().then(() =>
      this.#transaction(() => this.#applyVersionCommit(command, command.binding)),
    );
  }

  /** Read one artifact's source binding, or null when it is not linked. */
  findSourceBinding(
    projectId: string,
    artifactId: string,
  ): Promise<SourceBindingRecord | null> {
    return Promise.resolve().then(() =>
      this.#readSourceBindingOrNull(projectId, artifactId)
    );
  }

  /**
   * Record one lazily observed freshness state. The observation never changes
   * versions, the stored capture fingerprint, or the action history.
   */
  recordSourceFreshness(
    command: RecordSourceFreshness,
  ): Promise<SourceBindingRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const update = this.#database
          .prepare(
            `UPDATE artifacts
             SET source_status = ?, source_verified_at = ?
             WHERE project_id = ? AND id = ?
               AND deleted_at IS NULL AND source_path IS NOT NULL`,
          )
          .run(
            command.freshness,
            command.verifiedAt,
            command.projectId,
            command.artifactId,
          );
        if (update.changes !== 1) throw missingSourceBinding();
        return this.#readSourceBinding(command.projectId, command.artifactId);
      }),
    );
  }

  /**
   * Re-point one binding at a moved source file, appending the attributed
   * action record in the same transaction. Artifact identity, versions,
   * comments, and attachments are untouched.
   */
  relinkSource(command: RelinkSourceBinding): Promise<SourceBindingRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const artifact = this.#readArtifact(
          command.projectId,
          command.artifactId,
        );
        if (this.#hasRelinkAction(command)) {
          return this.#readSourceBinding(command.projectId, command.artifactId);
        }
        this.#writeSourceBinding(
          command.projectId,
          command.artifactId,
          command.binding,
        );
        this.#insertAction({
          action: artifactActionKinds.relink,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: command.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          versionId: artifact.currentVersionId,
        });
        return this.#readSourceBinding(command.projectId, command.artifactId);
      }),
    );
  }

  #applyNewArtifactCommit(
    command: CommitNewArtifact,
    binding: SourceBindingWrite | null,
  ): PublishedVersion {
    const replayed = this.#findIdempotentResult(
      command.projectId,
      command.idempotencyKey,
      command.inputDigest,
    );
    if (replayed !== null) return replayed;
    this.#assertProjectActive(command.projectId);
    this.#assertStagedUploadReady(
      command.source,
      command.manifest.digest,
      command.createdAt,
    );

    this.#database
      .prepare(
        `INSERT INTO artifacts (
          id, project_id, name, search_name, access_setting,
          current_version_id, created_at, deleted_at,
          source_path, source_fingerprint, source_status, source_verified_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?)`,
      )
      .run(
        command.artifactId,
        command.projectId,
        command.name,
        normalizeArtifactSearchText(command.name),
        command.accessSetting,
        command.createdAt,
        binding === null ? null : binding.path,
        binding === null ? null : binding.fingerprint,
        binding === null ? null : sourceFreshnessStates.inSync,
        binding === null ? null : binding.verifiedAt,
      );

    this.#replaceTags(command.artifactId, command.tags);

    this.#insertVersion(
      command.projectId,
      command.artifactId,
      command.versionId,
      command.contentToken,
      command.createdAt,
      1,
      command.manifest,
      command.principalId,
    );
    this.#database
      .prepare("UPDATE artifacts SET current_version_id = ? WHERE id = ?")
      .run(command.versionId, command.artifactId);
    this.#insertAction({
      action: binding === null ? artifactActionKinds.publish : artifactActionKinds.link,
      actor: command.actor,
      artifactId: command.artifactId,
      authorizedByPrincipalId: command.authorizedByPrincipalId,
      createdAt: command.createdAt,
      idempotencyKey: command.idempotencyKey,
      principalId: command.principalId,
      projectId: command.projectId,
      versionId: command.versionId,
    });
    if (publicLinkTransition(null, command.accessSetting) !== null) {
      this.#insertAction({
        accessFrom: null,
        accessTo: command.accessSetting,
        action: artifactActionKinds.publicLinkEnable,
        actor: command.actor,
        artifactId: command.artifactId,
        authorizedByPrincipalId: command.authorizedByPrincipalId,
        createdAt: command.createdAt,
        idempotencyKey: companionIdempotencyKey(command.idempotencyKey),
        principalId: command.principalId,
        projectId: command.projectId,
        versionId: command.versionId,
      });
    }
    this.#insertIdempotency(
      command.projectId,
      command.idempotencyKey,
      command.inputDigest,
      command.artifactId,
      command.versionId,
      command.createdAt,
    );
    this.#sealStagedUpload(command.source, command.versionId);
    this.#queueMirrorJobIfEnabled(
      command.projectId,
      command.artifactId,
      command.versionId,
      command.createdAt,
    );

    return this.#readPublishedVersion(command.projectId, command.versionId, false);
  }

  #applyVersionCommit(
    command: CommitArtifactVersion,
    binding: SourceBindingWrite | null,
  ): PublishedVersion {
    const staged = command.stage === true && binding === null;
    const replayed = this.#findIdempotentResult(
      command.projectId,
      command.idempotencyKey,
      command.inputDigest,
    );
    if (replayed !== null) return replayed;
    this.#assertProjectActive(command.projectId);
    this.#assertStagedUploadReady(
      command.source,
      command.manifest.digest,
      command.createdAt,
    );

    const currentRow = this.#database
      .prepare(
        `SELECT current_version_id AS currentVersionId
         FROM artifacts
         WHERE project_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .get(command.projectId, command.artifactId);
    const current = z
      .object({currentVersionId: z.string()})
      .nullable()
      .parse(currentRow ?? null);
    if (current === null) {
      throw new ArtifactNotFound({message: "The artifact does not exist."});
    }
    if (current.currentVersionId !== command.expectedCurrentVersionId) {
      throw new PublishConflict({
        message: `The artifact moved to version ${current.currentVersionId}.`,
      });
    }

    const numberRow = this.#database
      .prepare(
        `SELECT COALESCE(MAX(number), 0) + 1 AS nextNumber
         FROM versions
         WHERE artifact_id = ?`,
      )
      .get(command.artifactId);
    const {nextNumber} = z
      .object({nextNumber: z.number().int().positive()})
      .parse(numberRow);

    this.#insertVersion(
      command.projectId,
      command.artifactId,
      command.versionId,
      command.contentToken,
      command.createdAt,
      nextNumber,
      command.manifest,
      command.principalId,
      staged ? command.expectedCurrentVersionId : null,
    );
    // A candidate leaves current where it is (CND-001): the base check above
    // ran inside this IMMEDIATE transaction, so no write can interleave.
    const update = staged ? null : this.#database
      .prepare(
        `UPDATE artifacts
         SET current_version_id = ?
         WHERE project_id = ? AND id = ? AND current_version_id = ? AND deleted_at IS NULL`,
      )
      .run(
        command.versionId,
        command.projectId,
        command.artifactId,
        command.expectedCurrentVersionId,
      );
    if (update !== null && update.changes !== 1) {
      throw new PublishConflict({
        message: "The artifact changed during publication.",
      });
    }
    if (binding !== null) {
      this.#writeSourceBinding(
        command.projectId,
        command.artifactId,
        binding,
      );
    }

    this.#insertAction({
      action: staged
        ? artifactActionKinds.candidateStage
        : binding === null ? artifactActionKinds.publish : artifactActionKinds.capture,
      actor: command.actor,
      artifactId: command.artifactId,
      authorizedByPrincipalId: command.authorizedByPrincipalId,
      createdAt: command.createdAt,
      idempotencyKey: command.idempotencyKey,
      principalId: command.principalId,
      projectId: command.projectId,
      versionId: command.versionId,
    });
    this.#insertIdempotency(
      command.projectId,
      command.idempotencyKey,
      command.inputDigest,
      command.artifactId,
      command.versionId,
      command.createdAt,
    );
    this.#sealStagedUpload(command.source, command.versionId);
    // Candidates are never mirrored (CND-006); promotion queues the mirror job.
    if (!staged) {
      this.#queueMirrorJobIfEnabled(
        command.projectId,
        command.artifactId,
        command.versionId,
        command.createdAt,
      );
    }

    return this.#readPublishedVersion(command.projectId, command.versionId, false);
  }

  // A binding write always sets the four columns together: the stored path and
  // fingerprint describe exactly the bytes the same transaction captured, so
  // the observed freshness is `in-sync` by construction.
  #writeSourceBinding(
    projectId: string,
    artifactId: string,
    binding: SourceBindingWrite,
  ): void {
    const update = this.#database
      .prepare(
        `UPDATE artifacts
         SET source_path = ?,
           source_fingerprint = ?,
           source_status = ?,
           source_verified_at = ?
         WHERE project_id = ? AND id = ?
           AND deleted_at IS NULL AND source_path IS NOT NULL`,
      )
      .run(
        binding.path,
        binding.fingerprint,
        sourceFreshnessStates.inSync,
        binding.verifiedAt,
        projectId,
        artifactId,
      );
    if (update.changes !== 1) throw missingSourceBinding();
  }

  #hasRelinkAction(command: RelinkSourceBinding): boolean {
    const row = this.#database
      .prepare(
        `SELECT id
         FROM actions
         WHERE project_id = ? AND artifact_id = ?
           AND idempotency_key = ? AND action = ?`,
      )
      .get(
        command.projectId,
        command.artifactId,
        command.idempotencyKey,
        artifactActionKinds.relink,
      );
    return z.object({id: z.string()}).nullable().parse(row ?? null) !== null;
  }

  #readSourceBinding(projectId: string, artifactId: string): SourceBindingRecord {
    const binding = this.#readSourceBindingOrNull(projectId, artifactId);
    if (binding === null) {
      throw new Error(
        "The source binding was not found after a successful write.",
      );
    }
    return binding;
  }

  #readSourceBindingOrNull(
    projectId: string,
    artifactId: string,
  ): SourceBindingRecord | null {
    const row = this.#database
      .prepare(
        `SELECT
          id AS artifactId,
          project_id AS projectId,
          source_fingerprint AS fingerprint,
          source_status AS freshness,
          source_verified_at AS lastVerifiedAt,
          source_path AS path
         FROM artifacts
         WHERE project_id = ? AND id = ?
           AND deleted_at IS NULL AND source_path IS NOT NULL`,
      )
      .get(projectId, artifactId);
    return sourceBindingRowSchema.nullable().parse(row ?? null);
  }

  changeAccessSetting(
    command: ChangeArtifactAccessSetting,
  ): Promise<ArtifactState> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const replayed = this.#findIdempotentManagementResult(
          command.projectId,
          "change_access",
          command.idempotencyKey,
          command.inputDigest,
        );
        if (replayed !== null) return replayed;
        const artifact = this.#readArtifact(command.projectId, command.artifactId);
        this.#assertExpectedCurrentVersion(
          artifact,
          command.expectedCurrentVersionId,
        );
        const update = this.#database
          .prepare(
            `UPDATE artifacts
             SET access_setting = ?
             WHERE project_id = ? AND id = ? AND current_version_id = ? AND deleted_at IS NULL`,
          )
          .run(
            command.accessSetting,
            command.projectId,
            command.artifactId,
            command.expectedCurrentVersionId,
          );
        if (update.changes !== 1) {
          throw changedDuringManagement();
        }
        this.#insertAction({
          accessFrom: artifact.accessSetting,
          accessTo: command.accessSetting,
          action: "change_access",
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: command.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          versionId: command.expectedCurrentVersionId,
        });
        const transition = publicLinkTransition(
          artifact.accessSetting,
          command.accessSetting,
        );
        if (transition !== null) {
          this.#insertAction({
            accessFrom: artifact.accessSetting,
            accessTo: command.accessSetting,
            action: transition,
            actor: command.actor,
            artifactId: command.artifactId,
            authorizedByPrincipalId: command.authorizedByPrincipalId,
            createdAt: command.createdAt,
            idempotencyKey: companionIdempotencyKey(command.idempotencyKey),
            principalId: command.principalId,
            projectId: command.projectId,
            versionId: command.expectedCurrentVersionId,
          });
        }
        this.#insertIdempotency(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
          command.artifactId,
          command.expectedCurrentVersionId,
          command.createdAt,
          "change_access",
          command.accessSetting,
        );
        return this.#readArtifactState(
          command.projectId,
          command.artifactId,
          command.expectedCurrentVersionId,
          command.accessSetting,
          false,
        );
      }),
    );
  }

  renameArtifact(command: RenameArtifact): Promise<ArtifactState> {
    return Promise.resolve().then(() => this.#transaction(() => {
      const replayed = this.#findIdempotentManagementResult(
        command.projectId, "rename", command.idempotencyKey, command.inputDigest,
      );
      if (replayed !== null) return {...replayed, artifact: {...replayed.artifact, name: command.name}};
      const artifact = this.#readArtifact(command.projectId, command.artifactId);
      this.#assertExpectedCurrentVersion(artifact, command.expectedCurrentVersionId);
      const update = this.#database.prepare(`
        UPDATE artifacts SET name = ?, search_name = ?
        WHERE project_id = ? AND id = ? AND name = ?
          AND current_version_id = ? AND deleted_at IS NULL
      `).run(command.name, normalizeArtifactSearchText(command.name), command.projectId,
        command.artifactId, command.expectedName, command.expectedCurrentVersionId);
      if (update.changes !== 1) throw changedDuringManagement();
      this.#insertAction({
        action: artifactActionKinds.rename,
        actor: command.actor,
        artifactId: command.artifactId,
        authorizedByPrincipalId: command.authorizedByPrincipalId,
        createdAt: command.createdAt,
        idempotencyKey: command.idempotencyKey,
        principalId: command.principalId,
        projectId: command.projectId,
        versionId: command.expectedCurrentVersionId,
      });
      this.#insertIdempotency(command.projectId, command.idempotencyKey,
        command.inputDigest, command.artifactId, command.expectedCurrentVersionId,
        command.createdAt, "rename", artifact.accessSetting);
      return this.#readArtifactState(command.projectId, command.artifactId,
        command.expectedCurrentVersionId, artifact.accessSetting, false);
    }));
  }

  changeTags(command: ChangeArtifactTags): Promise<ArtifactState> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const replayed = this.#findIdempotentTagResult(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
        );
        if (replayed !== null) return replayed;
        const artifact = this.#readArtifact(command.projectId, command.artifactId);
        this.#assertExpectedCurrentVersion(
          artifact,
          command.expectedCurrentVersionId,
        );
        this.#replaceTags(command.artifactId, command.tags);
        this.#insertAction({
          action: artifactActionKinds.changeTags,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: command.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          versionId: command.expectedCurrentVersionId,
        });
        this.#insertIdempotency(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
          command.artifactId,
          command.expectedCurrentVersionId,
          command.createdAt,
          "change_tags",
          artifact.accessSetting,
          JSON.stringify(command.tags),
        );
        return this.#readArtifactState(
          command.projectId,
          command.artifactId,
          command.expectedCurrentVersionId,
          artifact.accessSetting,
          false,
          command.tags,
        );
      }),
    );
  }

  deleteArtifact(command: DeleteArtifact): Promise<ArtifactDeletion> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const replayed = this.#findIdempotentDeletion(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
        );
        if (replayed !== null) return replayed;

        const artifact = this.#readArtifact(command.projectId, command.artifactId);
        this.#assertExpectedCurrentVersion(
          artifact,
          command.expectedCurrentVersionId,
        );
        const update = this.#database
          .prepare(
            `UPDATE artifacts
             SET deleted_at = ?
             WHERE project_id = ? AND id = ? AND current_version_id = ? AND deleted_at IS NULL`,
          )
          .run(
            command.createdAt,
            command.projectId,
            command.artifactId,
            command.expectedCurrentVersionId,
          );
        if (update.changes !== 1) {
          throw changedDuringManagement();
        }
        this.#insertAction({
          action: artifactActionKinds.delete,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: command.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          versionId: command.expectedCurrentVersionId,
        });
        this.#insertIdempotency(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
          command.artifactId,
          command.expectedCurrentVersionId,
          command.createdAt,
          "delete",
          artifact.accessSetting,
        );
        this.#queueGitHistoryDeletionIfPresent(
          command.projectId,
          command.artifactId,
          command.createdAt,
        );
        return this.#readDeletionResult(command.projectId, command.artifactId, false);
      }),
    );
  }

  findArtifact(projectId: string, artifactId: string): Promise<ArtifactRecord | null> {
    return Promise.resolve().then(() => this.#readArtifactOrNull(projectId, artifactId));
  }

  findArtifactForAdministration(
    projectId: string,
    artifactId: string,
  ): Promise<ArtifactRecord | null> {
    return Promise.resolve().then(() =>
      this.#readArtifactIncludingDeletedOrNull(projectId, artifactId)
    );
  }

  findVersionRecord(
    projectId: string,
    artifactId: string,
    versionId: string,
  ): Promise<ArtifactVersion | null> {
    return Promise.resolve().then(() => {
      const version = this.#readVersionOrNull(projectId, versionId, artifactId);
      if (version === null) return null;
      return {
        manifest: this.#readManifest(version),
        version,
      };
    });
  }

  findVersionMetadata(
    projectId: string,
    artifactId: string,
    versionId: string,
  ): Promise<VersionRecord | null> {
    return Promise.resolve().then(() =>
      this.#readVersionOrNull(projectId, versionId, artifactId)
    );
  }

  findCurrentVersion(
    projectId: string | null,
    artifactId: string,
  ): Promise<PublishedVersion | null> {
    return Promise.resolve().then(() => {
      const row = this.#database
        .prepare(
          `SELECT current_version_id AS currentVersionId
           FROM artifacts
           WHERE (? IS NULL OR project_id = ?) AND id = ? AND deleted_at IS NULL`,
        )
        .get(projectId, projectId, artifactId);
      const result = z
        .object({currentVersionId: z.string()})
        .nullable()
        .parse(row ?? null);
      return result === null
        ? null
        : projectId === null
        ? this.#readPublishedVersionById(result.currentVersionId, false)
        : this.#readPublishedVersion(projectId, result.currentVersionId, false);
    });
  }

  listArtifactVersions(
    projectId: string,
    artifactId: string,
    filter: VersionListFilter,
  ): Promise<readonly VersionRecord[]> {
    return Promise.resolve().then(() => {
      if (this.#readArtifactOrNull(projectId, artifactId) === null) return [];
      const rows = this.#database
        .prepare(
          `SELECT
            id,
            project_id AS projectId,
            artifact_id AS artifactId,
            number,
            manifest_digest AS manifestDigest,
            entry_path AS entryPath,
            routing_mode AS routingMode,
            content_token AS contentToken,
            publisher_principal_id AS publisherPrincipalId,
            created_at AS createdAt,
            state,
            base_version_id AS baseVersionId
           FROM versions
           WHERE project_id = ? AND artifact_id = ?
             AND ${versionListFilterSql(filter)}
           ORDER BY number DESC`,
        )
        .all(projectId, artifactId);
      return z.array(versionRowSchema).parse(rows);
    });
  }

  listArtifactVersionsPage(
    projectId: string,
    artifactId: string,
    cursor: PageCursor | null,
    limit: number,
    filter: VersionListFilter,
  ): Promise<PageResult<VersionRecord>> {
    return Promise.resolve().then(() => {
      if (this.#readArtifactOrNull(projectId, artifactId) === null) {
        return {items: [], nextCursor: null};
      }
      const cursorCreatedAt = cursor?.createdAt ?? null;
      const cursorId = cursor?.id ?? null;
      const rows = this.#database
        .prepare(
          `SELECT
            id,
            project_id AS projectId,
            artifact_id AS artifactId,
            number,
            manifest_digest AS manifestDigest,
            entry_path AS entryPath,
            routing_mode AS routingMode,
            content_token AS contentToken,
            publisher_principal_id AS publisherPrincipalId,
            created_at AS createdAt,
            state,
            base_version_id AS baseVersionId
           FROM versions
           WHERE project_id = ? AND artifact_id = ?
             AND ${versionListFilterSql(filter)}
             AND (? IS NULL OR created_at < ? OR (created_at = ? AND id < ?))
           ORDER BY created_at DESC, id DESC
           LIMIT ?`,
        )
        .all(
          projectId,
          artifactId,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorId,
          limit + 1,
        );
      return pageFromRows(z.array(versionRowSchema).parse(rows), limit);
    });
  }

  listManifestEntriesPage(
    projectId: string,
    artifactId: string,
    versionId: string,
    cursor: string | null,
    limit: number,
  ): Promise<ManifestEntryPage> {
    return Promise.resolve().then(() => {
      const rows = this.#database.prepare(
        `SELECT entry.path, entry.size, entry.media_type AS mediaType,
                entry.sha256, entry.disposition
         FROM manifest_entries entry
         JOIN versions version ON version.id = entry.version_id
         WHERE version.project_id = ? AND version.artifact_id = ?
           AND version.id = ? AND (? IS NULL OR entry.path > ?)
         ORDER BY entry.path LIMIT ?`,
      ).all(projectId, artifactId, versionId, cursor, cursor, limit + 1);
      const entries = z.array(storedManifestEntryRowSchema).parse(rows);
      return {
        entries: entries.slice(0, limit),
        nextCursor: entries.length > limit ? entries[limit - 1]?.path ?? null : null,
      };
    });
  }

  listArtifacts(command: ListArtifacts): Promise<ArtifactPage> {
    return Promise.resolve().then(() => {
      const cursorCreatedAt = command.cursor?.createdAt ?? null;
      const cursorId = command.cursor?.id ?? null;
      const cursorRank = command.cursor?.rank ?? null;
      const commentFilterSql = command.comments === "with"
        ? "commentCount > 0"
        : command.comments === "without"
          ? "commentCount = 0"
          : "1 = 1";
      const cursorSql = command.sort === "comments"
        ? `(
          ? IS NULL
          OR commentCount < ?
          OR (commentCount = ? AND (
            createdAt < ? OR (createdAt = ? AND id < ?)
          ))
        )`
        : `(
          ? IS NULL
          OR createdAt < ?
          OR (createdAt = ? AND id < ?)
        )`;
      const cursorParameters = command.sort === "comments"
        ? [cursorRank, cursorRank, cursorRank, cursorCreatedAt, cursorCreatedAt, cursorId]
        : [cursorCreatedAt, cursorCreatedAt, cursorCreatedAt, cursorId];
      const orderSql = command.sort === "comments"
        ? "commentCount DESC, createdAt DESC, id DESC"
        : "createdAt DESC, id DESC";
      const tagFilterJson = command.tags.length === 0
        ? null
        : JSON.stringify(command.tags);
      const rows = this.#database
        .prepare(
          `SELECT * FROM (
            SELECT
              id,
              project_id AS projectId,
              name,
              access_setting AS accessSetting,
              current_version_id AS currentVersionId,
              created_at AS createdAt,
              deleted_at AS deletedAt,
              (
                SELECT COUNT(*) FROM comment_threads
                WHERE comment_threads.project_id = artifacts.project_id
                  AND comment_threads.artifact_id = artifacts.id
              ) AS commentCount,
              (
                SELECT COUNT(*) FROM versions
                WHERE versions.project_id = artifacts.project_id
                  AND versions.artifact_id = artifacts.id
                  AND ${acceptedVersionSql("versions")}
              ) AS versionCount
            FROM artifacts
            WHERE project_id = ?
              AND deleted_at IS NULL
              AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))
              AND (
                ? IS NULL
                OR instr(search_name, ?) > 0
                OR EXISTS (
                  SELECT 1 FROM artifact_tags searched_tags
                  WHERE searched_tags.artifact_id = artifacts.id
                    AND searched_tags.tag = ?
                )
              )
              AND (
                ? IS NULL
                OR EXISTS (
                  SELECT 1 FROM artifact_tags
                  WHERE artifact_tags.artifact_id = artifacts.id
                    AND artifact_tags.tag IN (SELECT value FROM json_each(?))
                )
              )
          ) AS artifact_catalog
          WHERE ${commentFilterSql} AND ${cursorSql}
          ORDER BY ${orderSql}
          LIMIT ?`,
        )
        .all(
          command.projectId,
          artifactIdsJson(command.artifactIds),
          artifactIdsJson(command.artifactIds),
          command.search ?? null,
          command.search ?? null,
          command.search ?? null,
          tagFilterJson,
          tagFilterJson,
          ...cursorParameters,
          command.limit + 1,
      );
      return pageFromRows(
        this.#withTagsForArtifacts(z.array(artifactListRowSchema).parse(rows)),
        command.limit,
        command.sort === "comments" ? ({commentCount}) => commentCount : null,
      );
    });
  }

  /** List one bounded installation-wide page of active public-link artifacts. */
  listPublicLinks(command: ListPublicLinks): Promise<PublicLinkInventoryPage> {
    return Promise.resolve().then(() => {
      const cursorCreatedAt = command.cursor?.createdAt ?? null;
      const cursorId = command.cursor?.id ?? null;
      const rows = this.#database
        .prepare(
          `SELECT
            artifact.id AS artifactId,
            artifact.project_id AS projectId,
            artifact.name AS artifactName,
            artifact.access_setting AS accessSetting,
            artifact.current_version_id AS currentVersionId,
            artifact.created_at AS artifactCreatedAt,
            artifact.deleted_at AS artifactDeletedAt,
            project.installation_id AS installationId,
            project.name AS projectName,
            project.created_at AS projectCreatedAt,
            project.archived_at AS projectArchivedAt,
            version.id AS versionId,
            version.number AS versionNumber,
            version.manifest_digest AS manifestDigest,
            version.entry_path AS entryPath,
            version.routing_mode AS routingMode,
            version.content_token AS contentToken,
            version.publisher_principal_id AS publisherPrincipalId,
            version.created_at AS versionCreatedAt,
            version.state AS versionState,
            version.base_version_id AS baseVersionId,
            (
              SELECT entry.created_at FROM actions AS entry
              WHERE entry.project_id = artifact.project_id
                AND entry.artifact_id = artifact.id
                AND entry.action = 'public_link_enable'
              ORDER BY entry.created_at DESC, entry.id DESC
              LIMIT 1
            ) AS madePublicAt,
            (
              SELECT entry.actor_name FROM actions AS entry
              WHERE entry.project_id = artifact.project_id
                AND entry.artifact_id = artifact.id
                AND entry.action = 'public_link_enable'
              ORDER BY entry.created_at DESC, entry.id DESC
              LIMIT 1
            ) AS madePublicByName
           FROM artifacts artifact
           INNER JOIN projects project ON project.id = artifact.project_id
           INNER JOIN versions version
             ON version.project_id = artifact.project_id
             AND version.artifact_id = artifact.id
             AND version.id = artifact.current_version_id
           WHERE artifact.deleted_at IS NULL
             AND artifact.access_setting = 'public_link'
             AND (
               ? IS NULL
               OR artifact.created_at < ?
               OR (artifact.created_at = ? AND artifact.id < ?)
             )
           ORDER BY artifact.created_at DESC, artifact.id DESC
           LIMIT ?`,
        )
        .all(
          cursorCreatedAt,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorId,
          command.limit + 1,
        );
      const parsedRows = z.array(publicLinkInventoryRowSchema).parse(rows);
      const artifacts = this.#withTagsForArtifacts(parsedRows.map((row) => ({
        accessSetting: row.accessSetting,
        createdAt: row.artifactCreatedAt,
        currentVersionId: row.currentVersionId,
        deletedAt: row.artifactDeletedAt,
        id: row.artifactId,
        name: row.artifactName,
        projectId: row.projectId,
      })));
      return publicLinkPageFromRows(parsedRows, artifacts, command.limit);
    });
  }

  listArtifactActions(command: ListArtifactActions): Promise<ArtifactActionPage> {
    return Promise.resolve().then(() => {
      const cursorCreatedAt = command.cursor?.createdAt ?? null;
      const cursorId = command.cursor?.id ?? null;
      const rows = this.#database
        .prepare(
          `SELECT
            id,
            project_id AS projectId,
            artifact_id AS artifactId,
            version_id AS versionId,
            action,
            principal_id AS principalId,
            authorized_by_principal_id AS authorizedByPrincipalId,
            idempotency_key AS idempotencyKey,
            created_at AS createdAt
           FROM actions
           WHERE project_id = ? AND artifact_id = ?
             AND action IN (${artifactHistoryActionKindSql})
             AND (
               ? IS NULL
               OR created_at < ?
               OR (created_at = ? AND id < ?)
             )
           ORDER BY created_at DESC, id DESC
           LIMIT ?`,
        )
        .all(
          command.projectId,
          command.artifactId,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorId,
          command.limit + 1,
        );
      return pageFromRows(
        z.array(artifactActionRowSchema).parse(rows),
        command.limit,
      );
    });
  }
  countActivity(query: ActivityCountQuery): Promise<ActivityFacets> {
    return Promise.resolve().then(() => {
      const statements = buildActivityFacetStatements(
        "sqlite",
        query,
        this.#installationId,
      );
      const count = (statement: ActivityStatement): number =>
        activityCountRowSchema.parse(
          this.#database.prepare(statement.text).get(...statement.values),
        ).count;
      return assembleActivityFacets(
        count(statements.matching),
        count(statements.total),
        z.array(activityPersonRowSchema).parse(
          this.#database.prepare(statements.people.text)
            .all(...statements.people.values),
        ),
      );
    });
  }
  listActivity(query: ActivityQuery): Promise<ActivityPage> {
    return Promise.resolve().then(() => {
      const statement = buildListActivityStatement(
        "sqlite",
        query,
        this.#installationId,
      );
      const rows = z.array(activitySqlRowSchema).parse(
        this.#database.prepare(statement.text).all(...statement.values),
      );
      const threadIds = snapshotThreadIds(rows, query.limit);
      if (threadIds.length === 0) {
        return assembleActivityPage(rows, [], [], query.limit);
      }
      const threads = z.array(commentThreadRowSchema).parse(
        this.#database
          .prepare(
            `${commentThreadColumns}
             WHERE t.id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(threadIds)),
      ).map(commentThreadFromRow);
      const repliesStatement = buildNewestRepliesStatement(
        "sqlite",
        threadIds,
        this.#installationId,
      );
      const replies = z.array(commentReplyRowSchema).parse(
        this.#database.prepare(repliesStatement.text)
          .all(...repliesStatement.values),
      ).map(commentReplyFromRow);
      return assembleActivityPage(rows, threads, replies, query.limit);
    });
  }
  summarizeActivity(projectIds: readonly string[]): Promise<ActivitySummary> {
    return Promise.resolve().then(() => {
      const {projects, totals} = buildSummaryStatements(
        "sqlite",
        projectIds,
        this.#installationId,
      );
      const total = activitySummaryTotalsSchema.parse(
        this.#database.prepare(totals.text).get(...totals.values),
      );
      return {
        ...total,
        projects: z.array(activityProjectSummarySchema).parse(
          this.#database.prepare(projects.text).all(...projects.values),
        ),
      };
    });
  }



  restoreVersion(command: RestoreArtifactVersion): Promise<ArtifactState> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const replayed = this.#findIdempotentManagementResult(
          command.projectId,
          "restore",
          command.idempotencyKey,
          command.inputDigest,
        );
        if (replayed !== null) return replayed;
        const artifact = this.#readArtifact(command.projectId, command.artifactId);
        this.#assertExpectedCurrentVersion(
          artifact,
          command.expectedCurrentVersionId,
        );
        const target = this.#readVersionOrNull(
          command.projectId,
          command.versionId,
          command.artifactId,
        );
        if (target === null) {
          throw new VersionNotFound({
            message: "The saved version does not exist on this artifact.",
          });
        }
        if (!isAcceptedVersionState(target.state)) throw versionNotRestorable();
        const update = this.#database
          .prepare(
            `UPDATE artifacts
             SET current_version_id = ?
             WHERE project_id = ? AND id = ? AND current_version_id = ? AND deleted_at IS NULL`,
          )
          .run(
            command.versionId,
            command.projectId,
            command.artifactId,
            command.expectedCurrentVersionId,
          );
        if (update.changes !== 1) {
          throw changedDuringManagement();
        }
        this.#insertAction({
          action: "restore",
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: command.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          versionId: command.versionId,
        });
        this.#insertIdempotency(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
          command.artifactId,
          command.versionId,
          command.createdAt,
          "restore",
          artifact.accessSetting,
        );
        return this.#readArtifactState(
          command.projectId,
          command.artifactId,
          command.versionId,
          artifact.accessSetting,
          false,
        );
      }),
    );
  }

  promoteCandidate(command: PromoteCandidateVersion): Promise<ArtifactState> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const replayed = this.#findIdempotentManagementResult(
          command.projectId,
          "promote",
          command.idempotencyKey,
          command.inputDigest,
        );
        if (replayed !== null) return replayed;
        const artifact = this.#readArtifact(command.projectId, command.artifactId);
        const candidate = this.#readOpenCandidate(command);
        if (artifact.currentVersionId !== candidate.baseVersionId) {
          throw candidateStale(candidate.number);
        }
        this.#database.prepare(`
          UPDATE versions SET state = ?
          WHERE project_id = ? AND artifact_id = ? AND id = ? AND state = ?
        `).run(
          versionStates.promoted,
          command.projectId,
          command.artifactId,
          command.versionId,
          versionStates.candidate,
        );
        const update = this.#database.prepare(`
          UPDATE artifacts SET current_version_id = ?
          WHERE project_id = ? AND id = ? AND current_version_id = ? AND deleted_at IS NULL
        `).run(command.versionId, command.projectId, command.artifactId, candidate.baseVersionId);
        if (update.changes !== 1) throw candidateStale(candidate.number);
        this.#insertAction({
          action: artifactActionKinds.candidatePromote,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: command.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          versionId: command.versionId,
        });
        this.#insertIdempotency(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
          command.artifactId,
          command.versionId,
          command.createdAt,
          "promote",
          artifact.accessSetting,
        );
        this.#queueMirrorJobIfEnabled(
          command.projectId,
          command.artifactId,
          command.versionId,
          command.createdAt,
        );
        return this.#readArtifactState(
          command.projectId,
          command.artifactId,
          command.versionId,
          artifact.accessSetting,
          false,
        );
      }),
    );
  }

  closeCandidate(command: CloseCandidateVersion): Promise<ArtifactState> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const replayed = this.#findIdempotentCandidateClosure(command);
        if (replayed !== null) return replayed;
        const artifact = this.#readArtifact(command.projectId, command.artifactId);
        this.#readOpenCandidate(command);
        this.#database.prepare(`
          UPDATE versions SET state = ?
          WHERE project_id = ? AND artifact_id = ? AND id = ? AND state = ?
        `).run(
          command.outcome,
          command.projectId,
          command.artifactId,
          command.versionId,
          versionStates.candidate,
        );
        this.#insertAction({
          action: artifactActionKinds.candidateReject,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.createdAt,
          detail: {how: command.outcome},
          idempotencyKey: command.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          versionId: command.versionId,
        });
        this.#insertIdempotency(
          command.projectId,
          command.idempotencyKey,
          command.inputDigest,
          command.artifactId,
          command.versionId,
          command.createdAt,
          "reject",
          artifact.accessSetting,
        );
        return this.#readCandidateState(command.projectId, command.artifactId, command.versionId, false);
      }),
    );
  }

  #readOpenCandidate(command: PromoteCandidateVersion): VersionRecord & {readonly baseVersionId: string} {
    const version = this.#readVersionOrNull(command.projectId, command.versionId, command.artifactId);
    if (version === null) {
      throw new VersionNotFound({message: "The saved version does not exist on this artifact."});
    }
    if (version.state !== versionStates.candidate || version.baseVersionId === null) {
      throw candidateNotOpen(version);
    }
    return {...version, baseVersionId: version.baseVersionId};
  }

  #findIdempotentCandidateClosure(command: CloseCandidateVersion): ArtifactState | null {
    const row = this.#database.prepare(`
      SELECT input_digest AS inputDigest, operation, version_id AS versionId,
        artifact_id AS artifactId, access_setting AS accessSetting, tags_json AS tagsJson
      FROM idempotency_records
      WHERE project_id = ? AND idempotency_key = ?
    `).get(command.projectId, command.idempotencyKey);
    const parsed = idempotencyRowSchema.nullable().parse(row ?? null);
    if (parsed === null) return null;
    if (parsed.inputDigest !== command.inputDigest || parsed.operation !== "reject") {
      throw new IdempotencyConflict({
        message: "The idempotency key was already used with different input.",
      });
    }
    return this.#readCandidateState(command.projectId, parsed.artifactId, parsed.versionId, true);
  }

  #readCandidateState(
    projectId: string,
    artifactId: string,
    versionId: string,
    replayed: boolean,
  ): ArtifactState {
    const artifact = this.#readArtifact(projectId, artifactId);
    const version = this.#readVersionOrNull(projectId, versionId, artifactId);
    if (version === null) {
      throw new Error(`Candidate state references missing version ${versionId}.`);
    }
    return {artifact, replayed, version};
  }

  findIdempotentPublication(
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
  ): Promise<PublishedVersion | null> {
    return Promise.resolve().then(() =>
      this.#findIdempotentResult(projectId, idempotencyKey, inputDigest),
    );
  }

  findPublicationByIdempotencyKey(
    projectId: string,
    principalId: string,
    idempotencyKey: string,
  ): Promise<PublishedVersion | null> {
    return Promise.resolve().then(() =>
      this.#findPublicationByIdempotencyKeyResult(
        projectId,
        principalId,
        idempotencyKey,
      ),
    );
  }

  hasReusableContent(projectId: string, sha256: string, size: number): Promise<boolean> {
    return Promise.resolve().then(() => this.#database.prepare(
      `SELECT 1 FROM manifest_entries e
       JOIN versions v ON v.id = e.version_id
       JOIN artifacts a ON a.id = v.artifact_id
       JOIN projects p ON p.id = a.project_id
       WHERE e.sha256 = ? AND e.size = ? AND a.project_id = ?
         AND a.deleted_at IS NULL AND p.archived_at IS NULL AND p.installation_id = ? LIMIT 1`,
    ).get(sha256, size, projectId, this.#installationId) !== undefined);
  }

  findVersionContent(
    contentToken: string,
    requestedPath: string,
    fallback: "entry" | "none",
  ): Promise<VersionContent | null> {
    return Promise.resolve().then(() => {
      const row = this.#database
        .prepare(
          `SELECT
            a.access_setting AS accessSetting,
            a.id AS artifactId,
            a.project_id AS projectId,
            v.content_token AS contentToken,
            v.id AS versionId,
            e.path AS path,
            e.size AS size,
            e.media_type AS mediaType,
            e.sha256 AS sha256,
            e.disposition AS disposition
            , CASE WHEN v.id = a.current_version_id THEN 1 ELSE 0 END AS isCurrent
          FROM versions v
          JOIN artifacts a ON a.id = v.artifact_id
          JOIN manifest_entries e ON e.version_id = v.id
          WHERE v.content_token = ?
            AND e.path = CASE
              WHEN ? = '' THEN v.entry_path
              WHEN EXISTS (
                SELECT 1 FROM manifest_entries exact
                WHERE exact.version_id = v.id AND exact.path = ?
              ) THEN ?
              WHEN ? = 'entry' AND v.routing_mode = 'spa' THEN v.entry_path
              ELSE ?
            END
            AND a.deleted_at IS NULL`,
        )
        .get(
          contentToken,
          requestedPath,
          requestedPath,
          requestedPath,
          fallback,
          requestedPath,
        );
      const parsed = versionContentRowSchema.nullable().parse(row ?? null);
      if (parsed === null) return null;
      const entry: ManifestEntry = {
        disposition: parsed.disposition,
        mediaType: parsed.mediaType,
        path: parsed.path,
        sha256: parsed.sha256,
        size: parsed.size,
      };
      return {
        accessSetting: parsed.accessSetting,
        artifactId: parsed.artifactId,
        contentToken: parsed.contentToken,
        entry,
        isCurrent: parsed.isCurrent,
        projectId: parsed.projectId,
        versionId: parsed.versionId,
      };
    });
  }

  createContentBootstrap(
    command: CreateContentBootstrap,
  ): Promise<ContentBootstrapRecord> {
    return Promise.resolve().then(() => {
      this.#database
        .prepare(
          `INSERT INTO content_bootstraps (
            token_digest, principal_id, project_id, artifact_id, version_id,
            content_token, created_at, expires_at, consumed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          command.tokenDigest,
          command.principalId,
          command.projectId,
          command.artifactId,
          command.versionId,
          command.contentToken,
          command.createdAt,
          command.expiresAt,
        );
      return command;
    });
  }

  exchangeContentBootstrap(
    command: ExchangeContentBootstrap,
  ): Promise<ContentSessionRecord | null> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#database
          .prepare(
            `SELECT
              b.token_digest AS tokenDigest,
              b.principal_id AS principalId,
              b.project_id AS projectId,
              b.artifact_id AS artifactId,
              b.version_id AS versionId,
              b.content_token AS contentToken,
              b.created_at AS createdAt,
              b.expires_at AS expiresAt
            FROM content_bootstraps b
            JOIN artifacts a ON a.id = b.artifact_id
            WHERE b.token_digest = ?
              AND b.content_token = ?
              AND b.consumed_at IS NULL
              AND b.expires_at > ?
              AND a.deleted_at IS NULL`,
          )
          .get(
            command.bootstrapTokenDigest,
            command.contentToken,
            command.exchangedAt,
          );
        const bootstrap = contentBootstrapRowSchema.nullable().parse(row ?? null);
        if (bootstrap === null) return null;

        const consumed = this.#database
          .prepare(
            `UPDATE content_bootstraps
             SET consumed_at = ?
             WHERE token_digest = ? AND consumed_at IS NULL`,
          )
          .run(command.exchangedAt, command.bootstrapTokenDigest);
        if (consumed.changes !== 1) return null;

        const session: ContentSessionRecord = {
          artifactId: bootstrap.artifactId,
          contentToken: bootstrap.contentToken,
          createdAt: command.session.createdAt,
          expiresAt: command.session.expiresAt,
          principalId: bootstrap.principalId,
          projectId: bootstrap.projectId,
          tokenDigest: command.session.tokenDigest,
          versionId: bootstrap.versionId,
        };
        this.#database
          .prepare(
            `INSERT INTO content_sessions (
              token_digest, principal_id, project_id, artifact_id, version_id,
              content_token, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            session.tokenDigest,
            session.principalId,
            session.projectId,
            session.artifactId,
            session.versionId,
            session.contentToken,
            session.createdAt,
            session.expiresAt,
          );
        return session;
      }),
    );
  }

  findContentSession(
    tokenDigest: string,
    contentToken: string,
    requestTime: string,
  ): Promise<ContentSessionRecord | null> {
    return Promise.resolve().then(() => {
      const row = this.#database
        .prepare(
          `SELECT
            s.token_digest AS tokenDigest,
            s.principal_id AS principalId,
            s.project_id AS projectId,
            s.artifact_id AS artifactId,
            s.version_id AS versionId,
            s.content_token AS contentToken,
            s.created_at AS createdAt,
            s.expires_at AS expiresAt
          FROM content_sessions s
          JOIN artifacts a ON a.id = s.artifact_id
          WHERE s.token_digest = ?
            AND s.content_token = ?
            AND s.expires_at > ?
            AND a.deleted_at IS NULL`,
        )
        .get(tokenDigest, contentToken, requestTime);
      return contentSessionRowSchema.nullable().parse(row ?? null);
    });
  }

  createPreviewLease(command: CreatePreviewLease): Promise<ContentSessionRecord> {
    return Promise.resolve().then(() => {
      this.#database.prepare(
        `INSERT INTO content_sessions (
          token_digest, principal_id, project_id, artifact_id, version_id,
          content_token, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        command.tokenDigest,
        command.principalId,
        command.projectId,
        command.artifactId,
        command.versionId,
        command.contentToken,
        command.createdAt,
        command.expiresAt,
      );
      return command;
    });
  }

  findPreviewLease(
    tokenDigest: string,
    requestTime: string,
  ): Promise<ContentSessionRecord | null> {
    return Promise.resolve().then(() => {
      const row = this.#database.prepare(
        `SELECT
          s.token_digest AS tokenDigest,
          s.principal_id AS principalId,
          s.project_id AS projectId,
          s.artifact_id AS artifactId,
          s.version_id AS versionId,
          s.content_token AS contentToken,
          s.created_at AS createdAt,
          s.expires_at AS expiresAt
        FROM content_sessions s
        JOIN artifacts a ON a.id = s.artifact_id
        WHERE s.token_digest = ?
          AND s.expires_at > ?
          AND a.deleted_at IS NULL`,
      ).get(tokenDigest, requestTime);
      return contentSessionRowSchema.nullable().parse(row ?? null);
    });
  }

  async revokeContentSessions(principalIds: readonly string[]): Promise<void> {
    await Promise.resolve();
    if (principalIds.length === 0) return;
    this.#database.prepare(
      "DELETE FROM content_sessions WHERE principal_id IN (SELECT value FROM json_each(?))",
    ).run(JSON.stringify(principalIds));
  }

  createStagedUpload(command: CreateStagedUpload): Promise<StagedUpload> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        this.#assertProjectActive(command.projectId);
        this.#database
          .prepare(
            `INSERT INTO staged_uploads (
              id, project_id, principal_id, status, manifest_digest, entry_path,
              routing_mode, created_at, expires_at, committed_version_id,
              idempotency_key
            ) VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?, NULL, ?)`,
          )
          .run(
            command.id,
            command.projectId,
            command.principalId,
            command.manifest.digest,
            command.manifest.entryPath,
            command.manifest.routingMode,
            command.createdAt,
            command.expiresAt,
            command.idempotencyKey,
          );

        const insertFile = this.#database.prepare(
          `INSERT INTO staged_upload_files (
            upload_id, storage_token, path, size, media_type,
            sha256, disposition, uploaded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        );
        for (const file of command.files) {
          insertFile.run(
            command.id,
            file.storageToken,
            file.entry.path,
            file.entry.size,
            file.entry.mediaType,
            file.entry.sha256,
            file.entry.disposition,
          );
        }
        return this.#readStagedUpload(
          command.projectId,
          command.id,
          command.principalId,
        );
      }),
    );
  }

  findStagedUpload(
    projectId: string,
    uploadId: string,
    principalId: string,
  ): Promise<StagedUpload | null> {
    return Promise.resolve().then(() =>
      this.#readStagedUploadOrNull(projectId, uploadId, principalId),
    );
  }

  findStagedUploadByIdempotencyKey(
    projectId: string,
    principalId: string,
    idempotencyKey: string,
  ): Promise<StagedUpload | null> {
    return Promise.resolve().then(() => {
      const row = this.#database
        .prepare(
          `SELECT
            id AS id,
            project_id AS projectId,
            principal_id AS principalId,
            status AS status,
            manifest_digest AS manifestDigest,
            entry_path AS entryPath,
            routing_mode AS routingMode,
            created_at AS createdAt,
            expires_at AS expiresAt,
            committed_version_id AS committedVersionId,
            idempotency_key AS idempotencyKey,
            preparation_state AS preparationState,
            preparation_attempts AS preparationAttempts,
            preparation_lease_expires_at AS preparationLeaseExpiresAt,
            prepared_at AS preparedAt
          FROM staged_uploads
          WHERE project_id = ? AND principal_id = ? AND idempotency_key = ?`,
        )
        .get(projectId, principalId, idempotencyKey);
      const header = stagedUploadRowSchema.nullable().parse(row ?? null);
      if (header === null) return null;
      return this.#readStagedUploadByHeader(header);
    });
  }

  findStagedUploadFileSlot(
    projectId: string,
    uploadId: string,
    principalId: string,
    storageToken: string,
  ): Promise<StagedUploadFileSlot | null> {
    return Promise.resolve().then(() => {
      const header = stagedUploadFileSlotHeaderSchema.nullable().parse(
        this.#database.prepare(`
          SELECT status, expires_at AS expiresAt
          FROM staged_uploads
          WHERE project_id = ? AND id = ? AND principal_id = ?
        `).get(projectId, uploadId, principalId) ?? null,
      );
      if (header === null) return null;
      const row = stagedUploadFileRowSchema.nullable().parse(
        this.#database.prepare(`
          SELECT storage_token AS storageToken, path, size,
            media_type AS mediaType, sha256, disposition,
            uploaded_at AS uploadedAt,
            installed_at AS installedAt
          FROM staged_upload_files
          WHERE upload_id = ? AND storage_token = ?
        `).get(uploadId, storageToken) ?? null,
      );
      return {
        expiresAt: header.expiresAt,
        file: row === null ? null : {
          entry: {
            disposition: row.disposition,
            mediaType: row.mediaType,
            path: row.path,
            sha256: row.sha256,
            size: row.size,
          },
          installedAt: row.installedAt,
          storageToken: row.storageToken,
          uploadedAt: row.uploadedAt,
        },
        status: header.status,
      };
    });
  }

  claimExpiredStagedUploadForCleanup(
    uploadId: string,
    expiredBefore: string,
    now: string,
    staleClaimBefore: string,
  ): Promise<boolean> {
    return Promise.resolve().then(() => {
      const claimed = this.#database.prepare(`
        UPDATE staged_uploads
        SET cleanup_claimed_at = ?
        WHERE id = ? AND status = 'open' AND expires_at <= ?
          AND (preparation_lease_expires_at IS NULL OR preparation_lease_expires_at <= ?)
          AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at <= ?)
      `).run(now, uploadId, expiredBefore, now, staleClaimBefore);
      return claimed.changes === 1;
    });
  }

  releaseStagedUploadCleanupClaim(
    uploadId: string,
    claimedAt: string,
    staleClaimBefore: string,
  ): Promise<void> {
    return Promise.resolve().then(() => {
      this.#database.prepare(`
        UPDATE staged_uploads
        SET cleanup_claimed_at = ?
        WHERE id = ? AND status = 'open' AND cleanup_claimed_at = ?
      `).run(staleClaimBefore, uploadId, claimedAt);
      return undefined;
    });
  }

  listExpiredStagedUploads(
    expiredBefore: string,
    now: string,
    limit: number,
  ): Promise<readonly ExpiredStagedUpload[]> {
    return Promise.resolve().then(() => {
      const rows = this.#database.prepare(`
        WITH selected AS (
          SELECT id FROM staged_uploads
          WHERE status = 'open' AND expires_at <= ?
            AND (preparation_lease_expires_at IS NULL OR preparation_lease_expires_at <= ?)
          ORDER BY expires_at, id
          LIMIT ?
        )
        SELECT selected.id, file.storage_token AS storageToken
        FROM selected
        JOIN staged_upload_files file ON file.upload_id = selected.id
        ORDER BY selected.id, file.storage_token
      `).all(expiredBefore, now, limit);
      const grouped = new Map<string, Array<{readonly storageToken: string}>>();
      for (const row of z.array(expiredStagedUploadRowSchema).parse(rows)) {
        const files = grouped.get(row.id) ?? [];
        files.push({storageToken: row.storageToken});
        grouped.set(row.id, files);
      }
      return [...grouped].map(([id, files]) => ({files, id}));
    });
  }

  removeExpiredStagedFile(
    uploadId: string,
    storageToken: string,
    expiredBefore: string,
    now: string,
  ): Promise<void> {
    return Promise.resolve().then(() => {
      this.#database.prepare(`
        DELETE FROM staged_upload_files
        WHERE upload_id = ? AND storage_token = ? AND EXISTS (
          SELECT 1 FROM staged_uploads upload
          WHERE upload.id = staged_upload_files.upload_id
            AND upload.status = 'open' AND upload.expires_at <= ?
            AND (upload.preparation_lease_expires_at IS NULL OR upload.preparation_lease_expires_at <= ?)
        )
      `).run(uploadId, storageToken, expiredBefore, now);
      return undefined;
    });
  }

  removeExpiredStagedUpload(
    uploadId: string,
    expiredBefore: string,
    now: string,
  ): Promise<boolean> {
    return Promise.resolve().then(() => this.#transaction(() => {
      this.#database.prepare(`
        DELETE FROM staged_upload_files
        WHERE upload_id = ? AND EXISTS (
          SELECT 1 FROM staged_uploads upload
          WHERE upload.id = staged_upload_files.upload_id
            AND upload.status = 'open' AND upload.expires_at <= ?
            AND (upload.preparation_lease_expires_at IS NULL OR upload.preparation_lease_expires_at <= ?)
        )
      `).run(uploadId, expiredBefore, now);
      this.#database.prepare(`
        DELETE FROM prepared_manifest_entries
        WHERE upload_id = ? AND EXISTS (
          SELECT 1 FROM staged_uploads upload
          WHERE upload.id = prepared_manifest_entries.upload_id
            AND upload.status = 'open' AND upload.expires_at <= ?
            AND (upload.preparation_lease_expires_at IS NULL OR upload.preparation_lease_expires_at <= ?)
        )
      `).run(uploadId, expiredBefore, now);
      const deleted = this.#database.prepare(`
        DELETE FROM staged_uploads
        WHERE id = ? AND status = 'open' AND expires_at <= ?
          AND (preparation_lease_expires_at IS NULL OR preparation_lease_expires_at <= ?)
      `).run(uploadId, expiredBefore, now);
      return deleted.changes === 1;
    }));
  }

  claimUploadPreparation(
    uploadId: string,
    now: string,
    leaseExpiresAt: string,
  ): Promise<UploadPreparationClaim | null> {
    return Promise.resolve().then(() => {
      const row = this.#database.prepare(`
        UPDATE staged_uploads
        SET preparation_state = 'claimed',
          preparation_attempts = preparation_attempts + 1,
          preparation_lease_expires_at = ?
        WHERE id = ?
          AND status = 'open'
          AND cleanup_claimed_at IS NULL
          AND (
            preparation_state = 'none'
            OR (
              preparation_state = 'claimed'
              AND preparation_lease_expires_at IS NOT NULL
              AND preparation_lease_expires_at <= ?
            )
          )
        RETURNING preparation_state AS preparationState,
          preparation_attempts AS attempts,
          preparation_lease_expires_at AS leaseExpiresAt
      `).get(leaseExpiresAt, uploadId, now);
      const parsed = z.object({
        attempts: nonnegativeIntegerSchema,
        leaseExpiresAt: z.string(),
        preparationState: preparationStateSchema,
      }).nullable().parse(row ?? null);
      if (parsed === null) return null;
      return {...parsed, uploadId};
    });
  }

  renewUploadPreparation(
    uploadId: string,
    attempts: number,
    now: string,
    leaseExpiresAt: string,
  ): Promise<boolean> {
    return Promise.resolve().then(() => {
      const updated = this.#database.prepare(`
        UPDATE staged_uploads
        SET preparation_lease_expires_at = ?
        WHERE id = ?
          AND status = 'open'
          AND preparation_state = 'claimed'
          AND preparation_attempts = ?
          AND preparation_lease_expires_at IS NOT NULL
          AND preparation_lease_expires_at > ?
        RETURNING id
      `).get(leaseExpiresAt, uploadId, attempts, now);
      return updated !== undefined;
    });
  }

  recordStagedFileInstalled(
    uploadId: string,
    storageToken: string,
    attempts: number,
    installedAt: string,
  ): Promise<void> {
    return Promise.resolve().then(() => {
      const updated = this.#database.prepare(`
        UPDATE staged_upload_files
        SET installed_at = ?
        WHERE upload_id = ?
          AND storage_token = ?
          AND EXISTS (
            SELECT 1 FROM staged_uploads u
            WHERE u.id = staged_upload_files.upload_id
              AND u.status = 'open'
              AND u.preparation_state = 'claimed'
              AND u.preparation_attempts = ?
          )
        RETURNING path
      `).get(installedAt, uploadId, storageToken, attempts);
      if (updated === undefined) {
        throw new UploadPreparationLeaseLost();
      }
      return undefined;
    });
  }

  markUploadPrepared(
    uploadId: string,
    attempts: number,
    preparedAt: string,
  ): Promise<void> {
    return Promise.resolve().then(() => {
      const updated = this.#database.prepare(`
        UPDATE staged_uploads
        SET preparation_state = 'prepared',
          prepared_at = ?
        WHERE id = ?
          AND status = 'open'
          AND preparation_state = 'claimed'
          AND preparation_attempts = ?
        RETURNING id
      `).get(preparedAt, uploadId, attempts);
      if (updated === undefined) {
        throw new UploadPreparationLeaseLost();
      }
      return undefined;
    });
  }

  writePreparedManifestEntries(
    uploadId: string,
    attempts: number,
    entries: readonly ManifestEntry[],
  ): Promise<void> {
    return Promise.resolve().then(() => this.#transaction(() => {
      const claimed = this.#database.prepare(`
        SELECT 1 FROM staged_uploads
        WHERE id = ?
          AND status = 'open'
          AND preparation_state = 'claimed'
          AND preparation_attempts = ?
      `).get(uploadId, attempts);
      if (claimed === undefined) {
        throw new UploadPreparationLeaseLost();
      }
      const insert = this.#database.prepare(`
        INSERT OR IGNORE INTO prepared_manifest_entries (
          upload_id, path, size, media_type, sha256, disposition
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const entry of entries) {
        insert.run(
          uploadId,
          entry.path,
          entry.size,
          entry.mediaType,
          entry.sha256,
          entry.disposition,
        );
      }
      return undefined;
    }));
  }

  countPreparedManifestEntries(uploadId: string): Promise<number> {
    return Promise.resolve().then(() => {
      const row = this.#database.prepare(`
        SELECT COUNT(*) AS count FROM prepared_manifest_entries WHERE upload_id = ?
      `).get(uploadId);
      const parsed = z.object({count: z.number()}).nullable().parse(row ?? null);
      return parsed?.count ?? 0;
    });
  }

  extendStagedUploadExpiry(
    uploadId: string,
    attempts: number,
    newExpiresAt: string,
  ): Promise<boolean> {
    return Promise.resolve().then(() => {
      const updated = this.#database.prepare(`
        UPDATE staged_uploads
        SET expires_at = ?
        WHERE id = ?
          AND status = 'open'
          AND preparation_state = 'claimed'
          AND preparation_attempts = ?
        RETURNING id
      `).get(newExpiresAt, uploadId, attempts);
      return updated !== undefined;
    });
  }

  releaseUploadPreparation(
    uploadId: string,
    attempts: number,
  ): Promise<void> {
    return Promise.resolve().then(() => {
      this.#database.prepare(`
        UPDATE staged_uploads
        SET preparation_state = 'none',
          preparation_lease_expires_at = NULL
        WHERE id = ?
          AND status = 'open'
          AND preparation_state = 'claimed'
          AND preparation_attempts = ?
      `).run(uploadId, attempts);
      return undefined;
    });
  }

  get committedStagingCleanup() {
    return committedStagingCleanupRepository((statement, values) => Promise.resolve().then(() =>
      this.#database.prepare(statement).all(...values)));
  }

  markStagedFileUploaded(
    projectId: string,
    uploadId: string,
    principalId: string,
    storageToken: string,
    uploadedAt: string,
    installedAt?: string,
  ): Promise<void> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        this.#assertProjectActive(projectId);
        const update = this.#database
          .prepare(
            `UPDATE staged_upload_files
             SET uploaded_at = ?, installed_at = COALESCE(?, installed_at)
             WHERE upload_id = ?
               AND storage_token = ?
               AND EXISTS (
                 SELECT 1 FROM staged_uploads u
                 WHERE u.id = staged_upload_files.upload_id
                   AND u.project_id = ?
                   AND u.principal_id = ?
                   AND u.status = 'open'
                   AND u.expires_at > ?
               )`,
          )
          .run(
            uploadedAt,
            installedAt ?? null,
            uploadId,
            storageToken,
            projectId,
            principalId,
            uploadedAt,
          );
        if (update.changes !== 1) {
          const upload = this.#readStagedUploadOrNull(
            projectId,
            uploadId,
            principalId,
          );
          if (upload === null) {
            throw new UploadNotFound({
              message: "The staged upload does not exist.",
            });
          }
          if (upload.status !== uploadStatuses.open) {
            throw new UploadClosed({
              message: "The staged upload is already committed.",
            });
          }
          if (upload.expiresAt <= uploadedAt) {
            throw new UploadExpired({message: "The staged upload has expired."});
          }
          throw new UploadFileNotFound({
            message: "The staged upload file does not exist.",
          });
        }
        return undefined;
      }),
    );
  }

  #assertExpectedCurrentVersion(
    artifact: ArtifactRecord,
    expectedCurrentVersionId: string,
  ): void {
    if (artifact.currentVersionId !== expectedCurrentVersionId) {
      throw new ArtifactMutationConflict({
        message: `The artifact moved to version ${artifact.currentVersionId}.`,
      });
    }
  }

  #assertProjectActive(projectId: string): void {
    const row = this.#database.prepare(
      "SELECT archived_at AS archivedAt FROM projects WHERE id = ?",
    ).get(projectId);
    const project = z.object({archivedAt: z.string().nullable()})
      .nullable()
      .parse(row ?? null);
    if (project === null || project.archivedAt !== null) {
      throw new ProjectArchived({
        message: "The project is archived and cannot accept new work.",
      });
    }
  }

  #findIdempotentManagementResult(
    projectId: string,
    operation: "change_access" | "promote" | "rename" | "restore",
    idempotencyKey: string,
    inputDigest: string,
  ): ArtifactState | null {
    const row = this.#database
      .prepare(
        `SELECT
          access_setting AS accessSetting,
          artifact_id AS artifactId,
          input_digest AS inputDigest,
          operation,
          tags_json AS tagsJson,
          version_id AS versionId
         FROM idempotency_records
         WHERE project_id = ? AND idempotency_key = ?`,
      )
      .get(projectId, idempotencyKey);
    const parsed = idempotencyRowSchema.nullable().parse(row ?? null);
    if (parsed === null) return null;
    if (
      parsed.inputDigest !== inputDigest ||
      parsed.operation !== operation ||
      parsed.accessSetting === null
    ) {
      throw new IdempotencyConflict({
        message: "The idempotency key was already used with different input.",
      });
    }
    return this.#readArtifactState(
      projectId,
      parsed.artifactId,
      parsed.versionId,
      parsed.accessSetting,
      true,
    );
  }

  #findIdempotentTagResult(
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
  ): ArtifactState | null {
    const row = this.#database
      .prepare(
        `SELECT
          access_setting AS accessSetting,
          artifact_id AS artifactId,
          input_digest AS inputDigest,
          operation,
          tags_json AS tagsJson,
          version_id AS versionId
         FROM idempotency_records
         WHERE project_id = ? AND idempotency_key = ?`,
      )
      .get(projectId, idempotencyKey);
    const parsed = idempotencyRowSchema.nullable().parse(row ?? null);
    if (parsed === null) return null;
    if (
      parsed.inputDigest !== inputDigest ||
      parsed.operation !== "change_tags" ||
      parsed.accessSetting === null ||
      parsed.tagsJson === null
    ) {
      throw new IdempotencyConflict({
        message: "The idempotency key was already used with different input.",
      });
    }
    const decoded: unknown = JSON.parse(parsed.tagsJson);
    const tags = z.array(z.string()).parse(decoded);
    return this.#readArtifactState(
      projectId,
      parsed.artifactId,
      parsed.versionId,
      parsed.accessSetting,
      true,
      tags,
    );
  }

  #findIdempotentDeletion(
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
  ): ArtifactDeletion | null {
    const row = this.#database
      .prepare(
        `SELECT
          access_setting AS accessSetting,
          artifact_id AS artifactId,
          input_digest AS inputDigest,
          operation,
          tags_json AS tagsJson,
          version_id AS versionId
         FROM idempotency_records
         WHERE project_id = ? AND idempotency_key = ?`,
      )
      .get(projectId, idempotencyKey);
    const parsed = idempotencyRowSchema.nullable().parse(row ?? null);
    if (parsed === null) return null;
    if (parsed.inputDigest !== inputDigest || parsed.operation !== "delete") {
      throw new IdempotencyConflict({
        message: "The idempotency key was already used with different input.",
      });
    }
    return this.#readDeletionResult(projectId, parsed.artifactId, true);
  }

  #readArtifact(projectId: string, artifactId: string): ArtifactRecord {
    const artifact = this.#readArtifactOrNull(projectId, artifactId);
    if (artifact === null) {
      throw new ArtifactNotFound({message: "The artifact does not exist."});
    }
    return artifact;
  }

  #readArtifactOrNull(projectId: string, artifactId: string): ArtifactRecord | null {
    const row = this.#database
      .prepare(
        `SELECT
          id,
          project_id AS projectId,
          name,
          access_setting AS accessSetting,
          current_version_id AS currentVersionId,
          created_at AS createdAt,
          deleted_at AS deletedAt
         FROM artifacts
         WHERE project_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .get(projectId, artifactId);
    const artifact = artifactRowSchema.nullable().parse(row ?? null);
    return artifact === null ? null : this.#withTags(artifact);
  }

  #readArtifactIncludingDeletedOrNull(
    projectId: string,
    artifactId: string,
  ): ArtifactRecord | null {
    const row = this.#database
      .prepare(
        `SELECT
          id,
          project_id AS projectId,
          name,
          access_setting AS accessSetting,
          current_version_id AS currentVersionId,
          created_at AS createdAt,
          deleted_at AS deletedAt
         FROM artifacts
         WHERE project_id = ? AND id = ?`,
      )
      .get(projectId, artifactId);
    const artifact = artifactRowSchema.nullable().parse(row ?? null);
    return artifact === null ? null : this.#withTags(artifact);
  }

  #withTags(artifact: z.infer<typeof artifactRowSchema>): ArtifactRecord {
    return {...artifact, tags: this.#readTags(artifact.id)};
  }

  #withTagsForArtifacts<Artifact extends z.infer<typeof artifactRowSchema>>(
    artifacts: readonly Artifact[],
  ): readonly (Artifact & Pick<ArtifactRecord, "tags">)[] {
    if (artifacts.length === 0) return [];
    const tagsByArtifact = new Map<string, string[]>();
    for (const artifact of artifacts) tagsByArtifact.set(artifact.id, []);
    const placeholders = artifacts.map(() => "?").join(", ");
    const rows = this.#database
      .prepare(
        `SELECT artifact_id AS artifactId, tag
         FROM artifact_tags
         WHERE artifact_id IN (${placeholders})
         ORDER BY artifact_id, tag`,
      )
      .all(...artifacts.map((artifact) => artifact.id));
    for (const row of z.array(artifactTagRowSchema).parse(rows)) {
      tagsByArtifact.get(row.artifactId)?.push(row.tag);
    }
    return artifacts.map((artifact) => ({
      ...artifact,
      tags: tagsByArtifact.get(artifact.id) ?? [],
    }));
  }

  #readTags(artifactId: string): readonly string[] {
    const rows = this.#database
      .prepare(
        `SELECT artifact_id AS artifactId, tag
         FROM artifact_tags
         WHERE artifact_id = ?
         ORDER BY tag`,
      )
      .all(artifactId);
    return z.array(artifactTagRowSchema).parse(rows).map((row) => row.tag);
  }

  #replaceTags(artifactId: string, tags: readonly string[]): void {
    this.#database.prepare("DELETE FROM artifact_tags WHERE artifact_id = ?")
      .run(artifactId);
    const insert = this.#database.prepare(
      "INSERT INTO artifact_tags (artifact_id, tag) VALUES (?, ?)",
    );
    for (const tag of tags) insert.run(artifactId, tag);
  }

  #readDeletionResult(
    projectId: string,
    artifactId: string,
    replayed: boolean,
  ): ArtifactDeletion {
    const artifact = this.#readArtifactIncludingDeletedOrNull(projectId, artifactId);
    if (artifact === null || artifact.deletedAt === null) {
      throw new Error(`Artifact ${artifactId} has no persisted tombstone.`);
    }
    const tombstone: ArtifactTombstone = {
      ...artifact,
      deletedAt: artifact.deletedAt,
    };
    const row = this.#database
      .prepare(
        `SELECT COUNT(*) AS retainedVersionCount
         FROM versions
         WHERE project_id = ? AND artifact_id = ?`,
      )
      .get(projectId, artifactId);
    const {retainedVersionCount} = z.object({
      retainedVersionCount: z.number().int().nonnegative(),
    }).parse(row);
    return {artifact: tombstone, replayed, retainedVersionCount};
  }

  #readArtifactState(
    projectId: string,
    artifactId: string,
    versionId: string,
    accessSetting: ArtifactRecord["accessSetting"],
    replayed: boolean,
    tags: readonly string[] | null = null,
  ): ArtifactState {
    const artifact = this.#readArtifact(projectId, artifactId);
    const version = this.#readVersionOrNull(projectId, versionId, artifactId);
    if (version === null) {
      throw new Error(`Artifact state references missing version ${versionId}.`);
    }
    return {
      artifact: {
        ...artifact,
        accessSetting,
        currentVersionId: versionId,
        tags: tags ?? artifact.tags,
      },
      replayed,
      version,
    };
  }

  #readManifest(version: VersionRecord) {
    const rows = this.#database
      .prepare(
        `SELECT
          path,
          size,
          media_type AS mediaType,
          sha256,
          disposition
         FROM manifest_entries
         WHERE version_id = ?
         ORDER BY path`,
      )
      .all(version.id);
    const storedEntries = z.array(storedManifestEntryRowSchema).parse(rows);
    const manifest = createManifest({
      entryPath: version.entryPath,
      files: storedEntries.map((entry) => ({
        mediaType: entry.mediaType,
        path: entry.path,
        sha256: entry.sha256,
        size: entry.size,
      })),
      routingMode: version.routingMode,
    });
    if (manifest.digest !== version.manifestDigest) {
      throw new Error(`Saved version ${version.id} has an invalid manifest digest.`);
    }
    const canonicalByPath = new Map(
      manifest.entries.map((entry) => [entry.path, entry] as const),
    );
    for (const stored of storedEntries) {
      const canonical = canonicalByPath.get(stored.path);
      if (canonical?.disposition !== stored.disposition) {
        throw new Error(`Saved version ${version.id} has invalid serving metadata.`);
      }
    }
    return manifest;
  }

  #readVersionOrNull(
    projectId: string,
    versionId: string,
    artifactId: string,
  ): VersionRecord | null {
    const row = this.#database
      .prepare(
        `SELECT
          id,
          project_id AS projectId,
          artifact_id AS artifactId,
          number,
          manifest_digest AS manifestDigest,
          entry_path AS entryPath,
          routing_mode AS routingMode,
          content_token AS contentToken,
          publisher_principal_id AS publisherPrincipalId,
          created_at AS createdAt,
          state,
          base_version_id AS baseVersionId
         FROM versions
         WHERE project_id = ? AND id = ? AND artifact_id = ?`,
      )
      .get(projectId, versionId, artifactId);
    return versionRowSchema.nullable().parse(row ?? null);
  }

  #findIdempotentResult(
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
  ): PublishedVersion | null {
    const row = this.#database
      .prepare(
        `SELECT
          access_setting AS accessSetting,
          artifact_id AS artifactId,
          input_digest AS inputDigest,
          operation,
          tags_json AS tagsJson,
          version_id AS versionId
         FROM idempotency_records
         WHERE project_id = ? AND idempotency_key = ?`,
      )
      .get(projectId, idempotencyKey);
    const parsed = idempotencyRowSchema.nullable().parse(row ?? null);
    if (parsed === null) return null;
    if (parsed.inputDigest !== inputDigest || parsed.operation !== "publish") {
      throw new IdempotencyConflict({
        message: "The idempotency key was already used with different input.",
      });
    }
    return this.#readPublishedVersion(projectId, parsed.versionId, true);
  }

  #findPublicationByIdempotencyKeyResult(
    projectId: string,
    principalId: string,
    idempotencyKey: string,
  ): PublishedVersion | null {
    const row = this.#database
      .prepare(
        `SELECT
          r.access_setting AS accessSetting,
          r.artifact_id AS artifactId,
          r.input_digest AS inputDigest,
          r.operation,
          r.tags_json AS tagsJson,
          r.version_id AS versionId
         FROM idempotency_records r
         JOIN versions v
           ON v.project_id = r.project_id AND v.id = r.version_id
         WHERE r.project_id = ? AND r.idempotency_key = ?
           AND v.publisher_principal_id = ?`,
      )
      .get(projectId, idempotencyKey, principalId);
    const parsed = idempotencyRowSchema.nullable().parse(row ?? null);
    if (parsed === null) return null;
    if (parsed.operation !== "publish") {
      throw new IdempotencyConflict({
        message: "The idempotency key was already used with different input.",
      });
    }
    return this.#readPublishedVersion(projectId, parsed.versionId, true);
  }

  /**
   * The first reply by a dispatch's own agent on a thread that dispatch holds
   * records that the agent answered. The derived key makes it exactly-once.
   */
  #recordDispatchAnswer(command: CreateCommentReply): void {
    const held = z.object({agentName: z.string(), dispatchId: z.string()}).nullable().parse(
      this.#database.prepare(`
        SELECT d.id AS dispatchId, d.agent_display_name AS agentName
        FROM comment_threads t
        JOIN agent_dispatches d ON d.id = t.dispatch_id
        JOIN registered_agents a ON a.id = d.agent_id
        WHERE t.id = ? AND t.project_id = ?
          AND d.state IN ('queued', 'claimed', 'delivered')
          AND a.principal_id = ?
      `).get(command.threadId, command.projectId, command.author.principalId) ?? null,
    );
    if (held === null) return;
    const insert = attributedInsert(
      {
        actor: actorSnapshotOfAuthor(command.author),
        authorizedByPrincipalId: command.author.authorizedByPrincipalId,
        principalId: command.author.principalId,
      },
      {
        action: "dispatch_addressed",
        createdAt: command.createdAt,
        detail: {subjectName: held.agentName},
        idempotencyKey: `dispatch_addressed:${held.dispatchId}`,
        projectId: command.projectId,
        subjectId: held.dispatchId,
        threadId: command.threadId,
      },
    );
    this.#database
      .prepare(positionalActionInsertOnceSql)
      .run(...positionalActionOnceValues(insert));
  }

  #insertAction(insert: ActionInsert): void {
    this.#database
      .prepare(positionalActionInsertSql)
      .run(...positionalActionValues(insert));
  }


  #assertStagedUploadReady(
    source: PublicationSource,
    manifestDigest: string,
    commitTime: string,
  ): void {
    const row = this.#database
      .prepare(
        `SELECT
          u.status AS status,
          u.expires_at AS expiresAt,
          u.manifest_digest AS manifestDigest,
          u.preparation_state AS preparationState,
          COUNT(f.storage_token) AS fileCount,
          COALESCE(SUM(CASE WHEN f.uploaded_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS readyCount,
          COALESCE(SUM(CASE WHEN f.installed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS installedCount
        FROM staged_uploads u
        LEFT JOIN staged_upload_files f ON f.upload_id = u.id
        WHERE u.project_id = ? AND u.id = ? AND u.principal_id = ?
        GROUP BY u.id`,
      )
      .get(source.projectId, source.uploadId, source.principalId);
    const upload = stagedUploadCommitRowSchema.nullable().parse(row ?? null);
    if (upload === null) {
      throw new UploadNotFound({message: "The staged upload does not exist."});
    }
    if (upload.status !== uploadStatuses.open) {
      throw new UploadClosed({
        message: "The staged upload is already committed.",
      });
    }
    if (upload.expiresAt <= commitTime) {
      throw new UploadExpired({message: "The staged upload has expired."});
    }
    if (
      upload.fileCount === 0 ||
      upload.readyCount !== upload.fileCount ||
      upload.installedCount !== upload.fileCount ||
      upload.preparationState !== preparationStates.prepared ||
      upload.manifestDigest !== manifestDigest
    ) {
      throw new UploadIncomplete({
        message: "Every declared upload file must be installed and prepared before commit.",
      });
    }
  }

  #sealStagedUpload(source: PublicationSource, versionId: string): void {
    const update = this.#database
      .prepare(
        `UPDATE staged_uploads
         SET status = 'committed', committed_version_id = ?
         WHERE project_id = ? AND id = ? AND principal_id = ? AND status = 'open'`,
      )
      .run(versionId, source.projectId, source.uploadId, source.principalId);
    if (update.changes !== 1) {
      throw new UploadClosed({
        message: "The staged upload changed during commit.",
      });
    }
    // The committed manifest is now durable in manifest_entries; the prepared
    // copy has no reader left and would otherwise accumulate forever.
    this.#database
      .prepare("DELETE FROM prepared_manifest_entries WHERE upload_id = ?")
      .run(source.uploadId);
  }

  #insertIdempotency(
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
    artifactId: string,
    versionId: string,
    createdAt: string,
    operation:
      | "change_access"
      | "change_tags"
      | "rename"
      | "delete"
      | "promote"
      | "publish"
      | "reject"
      | "restore" = "publish",
    accessSetting: ArtifactRecord["accessSetting"] | null = null,
    tagsJson: string | null = null,
  ): void {
    this.#database
      .prepare(
        `INSERT INTO idempotency_records (
          project_id, idempotency_key, input_digest, artifact_id, version_id,
          operation, access_setting, tags_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        projectId,
        idempotencyKey,
        inputDigest,
        artifactId,
        versionId,
        operation,
        accessSetting,
        tagsJson,
        createdAt,
      );
  }

  #insertVersion(
    projectId: string,
    artifactId: string,
    versionId: string,
    contentToken: string,
    createdAt: string,
    number: number,
    manifest: CommitNewArtifact["manifest"],
    publisherPrincipalId: string,
    baseVersionId: string | null = null,
  ): void {
    this.#database
      .prepare(
        `INSERT INTO versions (
          id, project_id, artifact_id, number, manifest_digest, entry_path,
          routing_mode, content_token, publisher_principal_id, created_at,
          state, base_version_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        versionId,
        projectId,
        artifactId,
        number,
        manifest.digest,
        manifest.entryPath,
        manifest.routingMode,
        contentToken,
        publisherPrincipalId,
        createdAt,
        baseVersionId === null ? versionStates.mainline : versionStates.candidate,
        baseVersionId,
      );

    const insertEntry = this.#database.prepare(
      `INSERT INTO manifest_entries (
        version_id, path, size, media_type, sha256, disposition
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const entry of manifest.entries) {
      insertEntry.run(
        versionId,
        entry.path,
        entry.size,
        entry.mediaType,
        entry.sha256,
        entry.disposition,
      );
    }
  }

  #queueMirrorJobIfEnabled(
    projectId: string,
    artifactId: string,
    versionId: string,
    createdAt: string,
  ): void {
    const setting = z.object({
      fileCopyBytes: z.number().int().nonnegative(),
      maximumCopiedFiles: z.number().int().positive(),
      storageBudgetBytes: z.number().int().nonnegative().nullable(),
      versionCopyBytes: z.number().int().nonnegative(),
    }).nullable().parse(this.#database.prepare(`
      SELECT file_copy_limit_bytes AS fileCopyBytes,
        version_copy_limit_bytes AS versionCopyBytes,
        maximum_copied_files AS maximumCopiedFiles,
        storage_budget_bytes AS storageBudgetBytes
      FROM git_history_project_settings
      WHERE installation_id = ? AND project_id = ? AND enabled = 1
    `).get(this.#installationId, projectId) ?? null);
    if (setting === null) return;
    this.#insertMirrorJob(projectId, artifactId, versionId, createdAt, {
      fileCopyBytes: setting.fileCopyBytes,
      logicalCopiedBytes: 0,
      logicalReservedBytes: 0,
      storageBudgetBytes: setting.storageBudgetBytes,
      versionCopyBytes: setting.versionCopyBytes,
    }, setting.maximumCopiedFiles);
  }

  #insertMirrorJob(
    projectId: string,
    artifactId: string,
    versionId: string,
    createdAt: string,
    limits: GitHistoryLimits,
    maximumCopiedFiles = defaultGitHistoryMaximumCopiedFiles,
  ): void {
    this.#database.prepare(`
      INSERT OR IGNORE INTO git_history_jobs (
        id, installation_id, project_id, artifact_id, version_id,
        kind, state, attempts, file_copy_limit_bytes,
        version_copy_limit_bytes, maximum_copied_files,
        storage_budget_bytes, copy_policy_digest, lease_expires_at,
        available_at, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'mirror-version', 'queued', 0,
        ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)
    `).run(
      gitHistoryJobId(gitHistoryJobKinds.mirrorVersion, artifactId, versionId),
      this.#installationId,
      projectId,
      artifactId,
      versionId,
      limits.fileCopyBytes,
      limits.versionCopyBytes,
      maximumCopiedFiles,
      limits.storageBudgetBytes,
      gitHistoryCopyPolicyDigest(limits, maximumCopiedFiles),
      createdAt,
      createdAt,
      createdAt,
    );
  }

  #queueGitHistoryDeletionIfPresent(
    projectId: string,
    artifactId: string,
    createdAt: string,
  ): void {
    const coordinates = this.#database.prepare(`
      SELECT artifact_id FROM git_history_repositories
      WHERE installation_id = ? AND project_id = ? AND artifact_id = ?
        AND status <> 'deleted'
    `).get(this.#installationId, projectId, artifactId);
    if (coordinates === undefined) return;
    this.#database.prepare(`
      INSERT OR IGNORE INTO git_history_jobs (
        id, installation_id, project_id, artifact_id, version_id,
        kind, state, attempts, available_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, 'delete-repository', 'queued', 0, ?, ?, ?)
    `).run(
      gitHistoryJobId(gitHistoryJobKinds.deleteRepository, artifactId, null),
      this.#installationId,
      projectId,
      artifactId,
      createdAt,
      createdAt,
      createdAt,
    );
    this.#database.prepare(`
      UPDATE git_history_repositories SET status = 'deleting', updated_at = ?
      WHERE installation_id = ? AND project_id = ? AND artifact_id = ?
    `).run(createdAt, this.#installationId, projectId, artifactId);
  }

  createThread(command: CreateCommentThread): Promise<CommentThreadCreation> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const anchorJson = serializeCommentAnchor(command);
        const replayed = this.#readIdempotentThreadRowOrNull(
          command.projectId,
          command.idempotencyKey,
        );
        if (replayed !== null) {
          if (
            replayed.artifactId !== command.artifactId ||
            replayed.versionId !== command.versionId ||
            replayed.path !== command.path ||
            replayed.body !== command.body ||
            replayed.anchorJson !== anchorJson
          ) {
            throw new IdempotencyConflict({
              message: "The idempotency key was already used with different input.",
            });
          }
          return {replayed: true, thread: commentThreadFromRow(replayed)};
        }
        this.#database
          .prepare(
            `INSERT INTO comment_threads (
              id, installation_id, project_id, artifact_id, version_id, path,
              anchor_json, body, state, author_principal_id,
              author_principal_kind, author_display_name,
              author_authorized_by_principal_id, resolved_at,
              resolved_by_principal_id, resolved_by_principal_kind,
              resolved_by_display_name, resolved_by_authorized_by_principal_id,
              idempotency_key, created_at, updated_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?,
              NULL, NULL, NULL, NULL, NULL, ?, ?, ?
            )`,
          )
          .run(
            command.id,
            command.installationId,
            command.projectId,
            command.artifactId,
            command.versionId,
            command.path,
            anchorJson,
            command.body,
            command.author.principalId,
            storedPrincipalKind(command.author.principalKind),
            command.author.displayName,
            command.author.authorizedByPrincipalId,
            command.idempotencyKey,
            command.createdAt,
            command.createdAt,
          );
        const createAction = commentActionIdentity(command.id);
        this.#insertAction({
          action: artifactActionKinds.commentCreate,
          actionId: createAction.actionId,
          actor: actorSnapshotOfAuthor(command.author),
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.author.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: createAction.idempotencyKey,
          principalId: command.author.principalId,
          projectId: command.projectId,
          threadId: command.id,
          versionId: command.versionId,
        });
        this.#bumpCommentRevision(command.artifactId, command.createdAt);
        return {
          replayed: false,
          thread: commentThreadFromRow(this.#readThreadRow(
            command.projectId,
            command.artifactId,
            command.id,
          )),
        };
      }),
    );
  }

  findThread(
    projectId: string,
    artifactId: string,
    threadId: string,
  ): Promise<CommentThreadRecord | null> {
    return Promise.resolve().then(() => {
      const row = this.#readThreadRowOrNull(projectId, artifactId, threadId);
      return row === null ? null : commentThreadFromRow(row);
    });
  }

  findIdempotentThread(
    projectId: string,
    idempotencyKey: string,
  ): Promise<CommentThreadRecord | null> {
    return Promise.resolve().then(() => {
      const row = this.#readIdempotentThreadRowOrNull(projectId, idempotencyKey);
      return row === null ? null : commentThreadFromRow(row);
    });
  }

  listThreads(command: ListCommentThreads): Promise<CommentThreadPage> {
    return Promise.resolve().then(() => {
      const cursorCreatedAt = command.cursor?.createdAt ?? null;
      const cursorId = command.cursor?.id ?? null;
      // Excluding actively dispatched threads by default is what makes a
      // send consumptive on every listing surface.
      const dispatchedPredicate =
        command.dispatched === dispatchedThreadFilters.include
          ? "1 = 1"
          : command.dispatched === dispatchedThreadFilters.only
          ? "t.dispatch_id IS NOT NULL"
          : "t.dispatch_id IS NULL";
      const rows = this.#database
        .prepare(
          `${commentThreadColumns}
           WHERE t.project_id = ? AND t.artifact_id = ?
             AND ${dispatchedPredicate}
             AND (? IS NULL OR t.version_id = ?)
             AND (? IS NULL OR t.state = ?)
             AND (? IS NULL OR t.updated_at >= ?)
             AND (
               ? IS NULL
               OR t.created_at < ?
               OR (t.created_at = ? AND t.id < ?)
             )
           ORDER BY t.created_at DESC, t.id DESC
           LIMIT ?`,
        )
        .all(
          command.projectId,
          command.artifactId,
          command.versionId,
          command.versionId,
          command.state,
          command.state,
          command.since,
          command.since,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorId,
          command.limit + 1,
        );
      const revisionRow = z.object({comment_revision: z.number().int()}).nullable()
        .parse(
          this.#database
            .prepare("SELECT comment_revision FROM artifacts WHERE id = ?")
            .get(command.artifactId) ?? null,
        );
      const page = pageFromRows(
        z.array(commentThreadRowSchema).parse(rows).map(commentThreadFromRow),
        command.limit,
      );
      return {...page, revision: revisionRow?.comment_revision ?? 0};
    });
  }

  commentRevision(projectId: string, artifactId: string): Promise<number | null> {
    return Promise.resolve().then(() => {
      const row = z.object({comment_revision: z.number().int()}).nullable()
        .parse(
          this.#database
            .prepare(
              "SELECT comment_revision FROM artifacts WHERE project_id = ? AND id = ?",
            )
            .get(projectId, artifactId) ?? null,
        );
      return row?.comment_revision ?? null;
    });
  }

  updateThread(command: UpdateCommentThread): Promise<CommentThreadRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#readThreadRowOrNull(
          command.projectId,
          command.artifactId,
          command.threadId,
        );
        if (row === null) throw missingComment();
        const resolution = command.state?.resolvedBy ?? null;
        this.#database
          .prepare(
            `UPDATE comment_threads
             SET body = ?,
               anchor_json = ?,
               state = ?,
               resolved_at = ?,
               resolved_by_principal_id = ?,
               resolved_by_principal_kind = ?,
               resolved_by_display_name = ?,
               resolved_by_authorized_by_principal_id = ?,
               updated_at = ?
             WHERE id = ? AND project_id = ? AND artifact_id = ?`,
          )
          .run(
            command.body ?? row.body,
            command.anchor === null
              ? row.anchorJson
              : serializeCommentAnchor(command.anchor),
            command.state?.state ?? row.state,
            command.state === null ? row.resolvedAt : command.state.resolvedAt,
            command.state === null
              ? row.resolvedByPrincipalId
              : resolution?.principalId ?? null,
            command.state === null
              ? row.resolvedByPrincipalKind
              : storedPrincipalKindOrNull(resolution?.principalKind),
            command.state === null
              ? row.resolvedByDisplayName
              : resolution?.displayName ?? null,
            command.state === null
              ? row.resolvedByAuthorizedByPrincipalId
              : resolution?.authorizedByPrincipalId ?? null,
            command.updatedAt,
            command.threadId,
            command.projectId,
            command.artifactId,
          );
        if (command.state?.state === commentThreadStates.open) {
          this.#releaseSpentDispatchMarker(command.threadId);
        }
        const commentAction = commentActionIdentity(command.threadId);
        this.#insertAction({
          action: commentUpdateActionKind(command),
          actionId: commentAction.actionId,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.updatedAt,
          idempotencyKey: commentAction.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          threadId: command.threadId,
          versionId: row.versionId,
        });
        this.#bumpCommentRevision(command.artifactId, command.updatedAt);
        return commentThreadFromRow(this.#readThreadRow(
          command.projectId,
          command.artifactId,
          command.threadId,
        ));
      }),
    );
  }

  deleteThread(command: DeleteCommentThread): Promise<CommentThreadDeletion> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#readThreadRowOrNull(
          command.projectId,
          command.artifactId,
          command.threadId,
        );
        if (row === null) throw missingComment();
        const dispatchState = z.object({
          state: agentDispatchStateSchema.nullable(),
        }).parse(
          this.#database.prepare(
            `SELECT d.state AS state
             FROM comment_threads t
             LEFT JOIN agent_dispatches d ON d.id = t.dispatch_id
             WHERE t.id = ? AND t.project_id = ? AND t.artifact_id = ?`,
          ).get(command.threadId, command.projectId, command.artifactId),
        ).state;
        if (dispatchHoldsCommentThread(dispatchState)) {
          throw dispatchedCommentDeletionConflict();
        }
        const removedReplies = this.#database
          .prepare("DELETE FROM comment_replies WHERE thread_id = ?")
          .run(command.threadId);
        this.#database
          .prepare(
            `DELETE FROM comment_threads
             WHERE id = ? AND project_id = ? AND artifact_id = ?`,
          )
          .run(command.threadId, command.projectId, command.artifactId);
        const commentAction = commentActionIdentity(command.threadId);
        this.#insertAction({
          action: artifactActionKinds.commentDelete,
          actionId: commentAction.actionId,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.deletedAt,
          idempotencyKey: commentAction.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          threadId: command.threadId,
          versionId: row.versionId,
        });
        this.#bumpCommentRevision(command.artifactId, command.deletedAt);
        return {
          deletedReplyCount: Number(removedReplies.changes),
          thread: commentThreadFromRow(row),
        };
      }),
    );
  }

  clearThreads(command: ClearCommentThreads): Promise<CommentThreadClearing> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const rows = z.array(clearableThreadRowSchema).parse(
          this.#database
            .prepare(
              `SELECT t.id AS id, t.version_id AS versionId,
                 d.state AS dispatchState
               FROM comment_threads t
               LEFT JOIN agent_dispatches d ON d.id = t.dispatch_id
               WHERE t.project_id = ? AND t.artifact_id = ?
                 AND (? IS NULL OR t.version_id = ?)
                 AND (? = 'all' OR t.state = 'resolved')
               ORDER BY t.created_at ASC, t.id ASC`,
            )
            .all(
              command.projectId,
              command.artifactId,
              command.versionId,
              command.versionId,
              command.scope,
            ),
        );
        let deleted = 0;
        let skippedDispatched = 0;
        for (const row of rows) {
          // Clearing never yanks work out from under an agent: a thread held
          // by a queued, claimed, or delivered dispatch stays, and the caller
          // learns how many did.
          if (dispatchHoldsCommentThread(row.dispatchState)) {
            skippedDispatched += 1;
            continue;
          }
          this.#database
            .prepare("DELETE FROM comment_replies WHERE thread_id = ?")
            .run(row.id);
          this.#database
            .prepare(
              `DELETE FROM comment_threads
               WHERE id = ? AND project_id = ? AND artifact_id = ?`,
            )
            .run(row.id, command.projectId, command.artifactId);
          const commentAction = commentActionIdentity(row.id);
          this.#insertAction({
            action: artifactActionKinds.commentDelete,
            actionId: commentAction.actionId,
            actor: command.actor,
            artifactId: command.artifactId,
            authorizedByPrincipalId: command.authorizedByPrincipalId,
            createdAt: command.clearedAt,
            idempotencyKey: commentAction.idempotencyKey,
            principalId: command.principalId,
            projectId: command.projectId,
            threadId: row.id,
            versionId: row.versionId,
          });
          deleted += 1;
        }
        if (deleted > 0) {
          this.#bumpCommentRevision(command.artifactId, command.clearedAt);
        }
        return {deleted, skippedDispatched};
      }),
    );
  }

  createReply(command: CreateCommentReply): Promise<CommentReplyCreation> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const replayed = this.#readIdempotentReplyRowOrNull(
          command.projectId,
          command.idempotencyKey,
        );
        if (replayed !== null) {
          if (
            replayed.threadId !== command.threadId ||
            replayed.body !== command.body
          ) {
            throw new IdempotencyConflict({
              message: "The idempotency key was already used with different input.",
            });
          }
          return {replayed: true, reply: commentReplyFromRow(replayed)};
        }
        const inserted = this.#database
          .prepare(
            `INSERT INTO comment_replies (
              id, thread_id, project_id, body, author_principal_id,
              author_principal_kind, author_display_name,
              author_authorized_by_principal_id, idempotency_key,
              created_at, updated_at
            )
            SELECT ?, t.id, t.project_id, ?, ?, ?, ?, ?, ?, ?, ?
            FROM comment_threads t
            WHERE t.id = ? AND t.project_id = ? AND t.artifact_id = ?
              AND t.state = 'open'`,
          )
          .run(
            command.id,
            command.body,
            command.author.principalId,
            storedPrincipalKind(command.author.principalKind),
            command.author.displayName,
            command.author.authorizedByPrincipalId,
            command.idempotencyKey,
            command.createdAt,
            command.createdAt,
            command.threadId,
            command.projectId,
            command.artifactId,
          );
        const thread = this.#readThreadRowOrNull(
          command.projectId,
          command.artifactId,
          command.threadId,
        );
        if (thread === null) throw missingComment();
        if (inserted.changes !== 1) {
          throw new CommentResolved({
            message: "The comment thread is resolved and cannot accept replies.",
          });
        }
        this.#touchThread(command.threadId, command.createdAt);
        const replyAction = commentActionIdentity(command.threadId);
        this.#insertAction({
          action: artifactActionKinds.commentReply,
          actionId: replyAction.actionId,
          actor: actorSnapshotOfAuthor(command.author),
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.author.authorizedByPrincipalId,
          createdAt: command.createdAt,
          idempotencyKey: replyAction.idempotencyKey,
          principalId: command.author.principalId,
          projectId: command.projectId,
          replyId: command.id,
          threadId: command.threadId,
          versionId: thread.versionId,
        });
        this.#recordDispatchAnswer(command);
        this.#bumpCommentRevision(command.artifactId, command.createdAt);
        return {
          replayed: false,
          reply: commentReplyFromRow(this.#readReplyRow(command.id)),
        };
      }),
    );
  }

  findIdempotentReply(
    projectId: string,
    idempotencyKey: string,
  ): Promise<CommentReplyRecord | null> {
    return Promise.resolve().then(() => {
      const row = this.#readIdempotentReplyRowOrNull(projectId, idempotencyKey);
      return row === null ? null : commentReplyFromRow(row);
    });
  }

  listReplies(threadId: string): Promise<readonly CommentReplyRecord[]> {
    return Promise.resolve().then(() =>
      z.array(commentReplyRowSchema).parse(
        this.#database
          .prepare(
            `${commentReplyColumns}
             WHERE r.thread_id = ?
             ORDER BY r.created_at ASC, r.id ASC`,
          )
          .all(threadId),
      ).map(commentReplyFromRow),
    );
  }

  updateReply(command: UpdateCommentReply): Promise<CommentReplyRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const thread = this.#requireReplyThread(command);
        this.#database
          .prepare(
            `UPDATE comment_replies
             SET body = ?, updated_at = ?
             WHERE id = ? AND thread_id = ?`,
          )
          .run(command.body, command.updatedAt, command.replyId, command.threadId);
        this.#touchThread(command.threadId, command.updatedAt);
        const commentAction = commentActionIdentity(command.threadId);
        this.#insertAction({
          action: artifactActionKinds.commentUpdate,
          actionId: commentAction.actionId,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.updatedAt,
          idempotencyKey: commentAction.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          replyId: command.replyId,
          threadId: command.threadId,
          versionId: thread.versionId,
        });
        this.#bumpCommentRevision(command.artifactId, command.updatedAt);
        return commentReplyFromRow(this.#readReplyRow(command.replyId));
      }),
    );
  }

  deleteReply(command: DeleteCommentReply): Promise<void> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const thread = this.#requireReplyThread(command);
        this.#database
          .prepare("DELETE FROM comment_replies WHERE id = ? AND thread_id = ?")
          .run(command.replyId, command.threadId);
        this.#touchThread(command.threadId, command.deletedAt);
        const commentAction = commentActionIdentity(command.threadId);
        this.#insertAction({
          action: artifactActionKinds.commentDelete,
          actionId: commentAction.actionId,
          actor: command.actor,
          artifactId: command.artifactId,
          authorizedByPrincipalId: command.authorizedByPrincipalId,
          createdAt: command.deletedAt,
          idempotencyKey: commentAction.idempotencyKey,
          principalId: command.principalId,
          projectId: command.projectId,
          replyId: command.replyId,
          threadId: command.threadId,
          versionId: thread.versionId,
        });
        this.#bumpCommentRevision(command.artifactId, command.deletedAt);
      }),
    );
  }

  versionContainsPath(
    projectId: string,
    versionId: string,
    path: string,
  ): Promise<boolean> {
    return Promise.resolve().then(() =>
      this.#database
        .prepare(
          `SELECT 1 AS found
           FROM manifest_entries entry
           INNER JOIN versions version ON version.id = entry.version_id
           WHERE version.project_id = ? AND entry.version_id = ? AND entry.path = ?`,
        )
        .get(projectId, versionId, path) !== undefined
    );
  }

  registerAgent(command: RegisterAgent): Promise<RegisteredAgentRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        // The connection key is scoped to the registering principal: one
        // principal never reclaims another's row, and with it another's
        // queued dispatches.
        const existing = this.#database
          .prepare(
            `SELECT id AS id FROM registered_agents
             WHERE installation_id = ? AND principal_id = ?
               AND connection_key = ?`,
          )
          .get(
            command.installationId,
            command.principalId,
            command.connectionKey,
          );
        const found = z.object({id: z.string()}).nullable().parse(
          existing ?? null,
        );
        if (found === null) {
          this.#database
            .prepare(
              `INSERT INTO registered_agents (
                id, installation_id, connection_key, display_name, kind,
                working_directory, agent_session_id, principal_id,
                created_at, last_seen_at, capabilities_json
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              command.id,
              command.installationId,
              command.connectionKey,
              command.displayName,
              command.kind,
              command.workingDirectory,
              command.agentSessionId,
              command.principalId,
              command.registeredAt,
              command.registeredAt,
              JSON.stringify(command.capabilities),
            );
          return this.#readRegisteredAgentRow(command.installationId, command.id);
        }
        // The id survives re-registration so pending dispatches stay queued
        // for the same agent across restarts and session replacements.
        this.#database
          .prepare(
            `UPDATE registered_agents
             SET display_name = ?, kind = ?, working_directory = ?,
               agent_session_id = ?, last_seen_at = ?, capabilities_json = ?
             WHERE installation_id = ? AND id = ?`,
          )
          .run(
            command.displayName,
            command.kind,
            command.workingDirectory,
            command.agentSessionId,
            command.registeredAt,
            JSON.stringify(command.capabilities),
            command.installationId,
            found.id,
          );
        return this.#readRegisteredAgentRow(command.installationId, found.id);
      }),
    );
  }

  disconnectAgent(installationId: string, agentId: string): Promise<void> {
    return Promise.resolve().then(() => {
      this.#database
        .prepare(
          "DELETE FROM registered_agents WHERE installation_id = ? AND id = ?",
        )
        .run(installationId, agentId);
      return undefined;
    });
  }

  listAgents(
    installationId: string,
    now: string,
  ): Promise<readonly RegisteredAgentPresence[]> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        // Rows are disposable liveness records: reap what stopped polling.
        this.#database
          .prepare(
            `DELETE FROM registered_agents
             WHERE installation_id = ? AND last_seen_at < ?`,
          )
          .run(
            installationId,
            isoBefore(now, registeredAgentRetentionMilliseconds),
          );
        const rows = this.#database
          .prepare(
            `${registeredAgentColumns}
             WHERE installation_id = ?
             ORDER BY created_at ASC, id ASC`,
          )
          .all(installationId);
        return z.array(registeredAgentRowSchema).parse(rows)
          .map((agent) => this.#agentPresence(agent));
      }),
    );
  }

  /**
   * Presence facts per spec §3.2, joined lazily at read: the working
   * dispatch is the newest claimed/delivered one whose bundle threads are
   * not all resolved, and no activity state is ever written here.
   */
  #agentPresence(agent: RegisteredAgentRecord): RegisteredAgentPresence {
    const latest = latestDispatchTransitionRowSchema.parse(
      this.#database
        .prepare(
          `SELECT MAX(updated_at) AS latestAt FROM agent_dispatches
           WHERE agent_id = ?`,
        )
        .get(agent.id),
    );
    const candidates = z.array(workingDispatchCandidateRowSchema).parse(
      this.#database
        .prepare(
          `SELECT id AS id, thread_ids_json AS threadIdsJson
           FROM agent_dispatches
           WHERE agent_id = ? AND state IN ('claimed', 'delivered')
           ORDER BY updated_at DESC, id DESC`,
        )
        .all(agent.id),
    );
    const active = candidates.find((candidate) =>
      this.#holdsUnresolvedThread(candidate.threadIdsJson)
    );
    return {
      activeDispatchId: active?.id ?? null,
      agent,
      latestDispatchTransitionAt: latest.latestAt,
    };
  }

  #holdsUnresolvedThread(threadIdsJson: string): boolean {
    const threadIds = threadIdsSchema.parse(JSON.parse(threadIdsJson));
    if (threadIds.length === 0) return false;
    const placeholders = threadIds.map(() => "?").join(", ");
    const counted = countRowSchema.parse(
      this.#database
        .prepare(
          `SELECT COUNT(*) AS resolvedCount FROM comment_threads
           WHERE state = 'resolved' AND id IN (${placeholders})`,
        )
        .get(...threadIds),
    );
    return counted.resolvedCount !== threadIds.length;
  }

  recordActivity(command: RecordAgentActivity): Promise<void> {
    return Promise.resolve().then(() => {
      // Beacons are display metadata: the newest write wins unconditionally,
      // and the read side applies TTL decay and the liveness gate.
      this.#database
        .prepare(
          `UPDATE registered_agents SET activity_state = ?, activity_at = ?
           WHERE installation_id = ? AND id = ?`,
        )
        .run(
          command.state,
          command.observedAt,
          command.installationId,
          command.agentId,
        );
      return undefined;
    });
  }

  findAgent(
    installationId: string,
    agentId: string,
  ): Promise<RegisteredAgentRecord | null> {
    return Promise.resolve().then(() => {
      const row = this.#database
        .prepare(
          `${registeredAgentColumns} WHERE installation_id = ? AND id = ?`,
        )
        .get(installationId, agentId);
      return registeredAgentRowSchema.nullable().parse(row ?? null);
    });
  }

  createDispatch(command: CreateAgentDispatch): Promise<AgentDispatchCreation> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const threadIdsJson = JSON.stringify(command.threadIds);
        const replayed = this.#readIdempotentDispatchRowOrNull(
          command.installationId,
          command.projectId,
          command.idempotencyKey,
        );
        if (replayed !== null) {
          if (
            replayed.agentId !== command.agentId ||
            replayed.threadIdsJson !== threadIdsJson ||
            replayed.note !== command.note
          ) {
            throw new IdempotencyConflict({
              message: "The idempotency key was already used with different input.",
            });
          }
          return {dispatch: agentDispatchFromRow(replayed), replayed: true};
        }
        // Every thread must be open and unclaimed by another dispatch inside
        // the same transaction that stamps the markers, so two concurrent
        // sends can never double-book a thread and a rejected bundle leaves
        // no partial markers behind.
        const checkThread = this.#database.prepare(
          `SELECT id AS id, state AS state, dispatch_id AS dispatchId
           FROM comment_threads
           WHERE id = ? AND installation_id = ? AND project_id = ?`,
        );
        for (const threadId of command.threadIds) {
          const row = dispatchThreadCheckRowSchema.nullable().parse(
            checkThread.get(
              threadId,
              command.installationId,
              command.projectId,
            ) ?? null,
          );
          if (row === null) {
            throw new InvalidDispatch({
              message:
                "The bundle references a comment thread that does not exist in this project.",
            });
          }
          if (row.state !== commentThreadStates.open) {
            throw new InvalidDispatch({
              message: "The bundle references a comment thread that is not open.",
            });
          }
          if (row.dispatchId !== null) {
            throw new InvalidDispatch({
              message:
                "The bundle references a comment thread that is already dispatched.",
            });
          }
        }
        this.#database
          .prepare(
            `INSERT INTO agent_dispatches (
              id, installation_id, project_id, agent_id, agent_display_name,
              thread_ids_json, note, state, sender_principal_id,
              sender_principal_kind, sender_display_name,
              sender_authorized_by_principal_id, idempotency_key,
              claimed_at, lease_expires_at, delivered_at, addressed_at,
              failed_at, failure_reason, canceled_at, created_at, updated_at
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?,
              NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?
            )`,
          )
          .run(
            command.id,
            command.installationId,
            command.projectId,
            command.agentId,
            command.agentDisplayName,
            threadIdsJson,
            command.note,
            command.sender.principalId,
            command.sender.principalKind,
            command.sender.displayName,
            command.sender.authorizedByPrincipalId,
            command.idempotencyKey,
            command.createdAt,
            command.createdAt,
          );
        // The marker moves the thread off the default listings, so it counts
        // as a thread edit: an incremental `since` poller must see it leave.
        const markThread = this.#database.prepare(
          `UPDATE comment_threads SET dispatch_id = ?, updated_at = ?
           WHERE id = ? AND project_id = ? AND state = 'open'
             AND dispatch_id IS NULL`,
        );
        for (const threadId of command.threadIds) {
          const marked = markThread.run(
            command.id,
            command.createdAt,
            threadId,
            command.projectId,
          );
          if (marked.changes !== 1) {
            throw new Error(
              `Comment thread ${threadId} could not be marked dispatched inside its validating transaction.`,
            );
          }
        }
        this.#insertAction(attributedInsert(
          {
            actor: actorSnapshotOfAuthor(command.sender),
            authorizedByPrincipalId: command.sender.authorizedByPrincipalId,
            principalId: command.sender.principalId,
          },
          {
            action: "dispatch_create",
            createdAt: command.createdAt,
            // Thread ids stay on the dispatch row: a 100-thread bundle exceeds the detail bound.
            detail: {agentId: command.agentId, subjectName: command.agentDisplayName},
            idempotencyKey: `dispatch_create:${command.id}`,
            projectId: command.projectId,
            subjectId: command.id,
          },
        ));
        if (command.threadIds.length > 0) {
          this.#bumpCommentRevisionForThreads(command.threadIds, command.createdAt);
        }
        return {
          dispatch: agentDispatchFromRow(
            this.#readDispatchRow(command.installationId, command.id),
          ),
          replayed: false,
        };
      }),
    );
  }

  claimNextDispatch(
    agentId: string,
    now: string,
    bumpHeartbeat: boolean,
  ): Promise<AgentDispatchRecord | null> {
    return Promise.resolve().then(() => {
      // A re-check inside one held poll is a pure read while nothing is
      // claimable: the request's first attempt already stamped the heartbeat,
      // so an empty mailbox must not open a write transaction every second.
      if (!bumpHeartbeat && !this.#claimAttemptHasWork(agentId, now)) {
        return null;
      }
      return this.#transaction(() => {
        // The poll request is the heartbeat, and every attempt that reaches
        // the write path — heartbeat or successful claim — refreshes it.
        this.#database
          .prepare("UPDATE registered_agents SET last_seen_at = ? WHERE id = ?")
          .run(now, agentId);
        // An expired lease returns its dispatch to the queue before the
        // oldest-queued selection, so a dead claimer never wedges the FIFO.
        this.#database
          .prepare(
            `UPDATE agent_dispatches
             SET state = 'queued', claimed_at = NULL, lease_expires_at = NULL,
               updated_at = ?
             WHERE agent_id = ? AND state = 'claimed' AND lease_expires_at < ?`,
          )
          .run(now, agentId, now);
        const active = this.#database
          .prepare(
            `SELECT id AS id FROM agent_dispatches
             WHERE agent_id = ? AND state = 'claimed' LIMIT 1`,
          )
          .get(agentId);
        // One-active-claim: while a claim is held, the next claim waits.
        if (active !== undefined) return null;
        const candidate = this.#database
          .prepare(
            `SELECT id AS id, installation_id AS installationId
             FROM agent_dispatches
             WHERE agent_id = ? AND state = 'queued'
             ORDER BY created_at ASC, id ASC
             LIMIT 1`,
          )
          .get(agentId);
        const oldest = z.object({id: z.string(), installationId: z.string()})
          .nullable().parse(candidate ?? null);
        if (oldest === null) return null;
        const claimed = this.#database
          .prepare(
            `UPDATE agent_dispatches
             SET state = 'claimed', claimed_at = ?, lease_expires_at = ?,
               updated_at = ?
             WHERE id = ? AND state = 'queued'`,
          )
          .run(
            now,
            isoAfter(now, agentDispatchLeaseMilliseconds),
            now,
            oldest.id,
          );
        if (claimed.changes !== 1) return null;
        return agentDispatchFromRow(
          this.#readDispatchRow(oldest.installationId, oldest.id),
        );
      });
    });
  }

  /**
   * Whether a claim re-check would change anything: an expired lease needs
   * the sweep before the FIFO, an unexpired active claim blocks the poll
   * outright, and otherwise only a queued dispatch is worth a transaction.
   */
  #claimAttemptHasWork(agentId: string, now: string): boolean {
    const expired = this.#database
      .prepare(
        `SELECT id AS id FROM agent_dispatches
         WHERE agent_id = ? AND state = 'claimed' AND lease_expires_at < ?
         LIMIT 1`,
      )
      .get(agentId, now);
    if (expired !== undefined) return true;
    const active = this.#database
      .prepare(
        `SELECT id AS id FROM agent_dispatches
         WHERE agent_id = ? AND state = 'claimed' LIMIT 1`,
      )
      .get(agentId);
    if (active !== undefined) return false;
    const queued = this.#database
      .prepare(
        `SELECT id AS id FROM agent_dispatches
         WHERE agent_id = ? AND state = 'queued' LIMIT 1`,
      )
      .get(agentId);
    return queued !== undefined;
  }

  markDelivered(command: MarkDispatchDelivered): Promise<AgentDispatchRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#readDispatchRowOrNull(
          command.installationId,
          command.dispatchId,
        );
        if (row === null) throw missingDispatch();
        this.#requireClaimHolder(row, command.agentId);
        if (row.state !== agentDispatchStates.claimed) {
          throw new DispatchStateConflict({
            message: `A ${row.state} dispatch cannot be reported delivered.`,
          });
        }
        this.#database
          .prepare(
            `UPDATE agent_dispatches
             SET state = 'delivered', delivered_at = ?, updated_at = ?
             WHERE id = ? AND state = 'claimed'`,
          )
          .run(command.deliveredAt, command.deliveredAt, row.id);
        return agentDispatchFromRow(
          this.#readDispatchRow(command.installationId, row.id),
        );
      }),
    );
  }

  markFailed(command: MarkDispatchFailed): Promise<AgentDispatchRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#readDispatchRowOrNull(
          command.installationId,
          command.dispatchId,
        );
        if (row === null) throw missingDispatch();
        this.#requireClaimHolder(row, command.agentId);
        if (
          row.state !== agentDispatchStates.claimed &&
          row.state !== agentDispatchStates.delivered
        ) {
          throw new DispatchStateConflict({
            message: `A ${row.state} dispatch cannot be reported failed.`,
          });
        }
        this.#failDispatch(row.id, command.reason, command.failedAt);
        return agentDispatchFromRow(
          this.#readDispatchRow(command.installationId, row.id),
        );
      }),
    );
  }

  cancelDispatch(command: CancelAgentDispatch): Promise<AgentDispatchRecord> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#readDispatchRowOrNull(
          command.installationId,
          command.dispatchId,
        );
        if (row === null || row.projectId !== command.projectId) {
          throw missingDispatch();
        }
        if (
          row.state !== agentDispatchStates.queued &&
          row.state !== agentDispatchStates.claimed
        ) {
          throw new DispatchStateConflict({
            message: `A ${row.state} dispatch cannot be canceled.`,
          });
        }
        // Cancellation clears the markers so the threads reappear in the
        // default listings: work is never silently lost.
        this.#database
          .prepare(
            `UPDATE agent_dispatches
             SET state = 'canceled', canceled_at = ?, updated_at = ?,
               claimed_at = NULL, lease_expires_at = NULL
             WHERE id = ?`,
          )
          .run(command.canceledAt, command.canceledAt, row.id);
        this.#bumpCommentRevisionForDispatch(row.id, command.canceledAt);
        this.#clearDispatchMarkers(row.id, command.canceledAt);
        return agentDispatchFromRow(
          this.#readDispatchRow(command.installationId, row.id),
        );
      }),
    );
  }

  listDispatches(command: ListAgentDispatches): Promise<AgentDispatchPage> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        this.#applyLazyProjectTransitions(
          command.installationId,
          command.projectId,
          command.now,
        );
        const cursorCreatedAt = command.cursor?.createdAt ?? null;
        const cursorId = command.cursor?.id ?? null;
        const rows = this.#database
          .prepare(
            `${agentDispatchColumns}
             WHERE d.installation_id = ? AND d.project_id = ?
               AND (? IS NULL OR d.state = ?)
               AND (? IS NULL OR d.agent_id = ?)
               AND (
                 ? IS NULL
                 OR d.created_at < ?
                 OR (d.created_at = ? AND d.id < ?)
               )
             ORDER BY d.created_at DESC, d.id DESC
             LIMIT ?`,
          )
          .all(
            command.installationId,
            command.projectId,
            command.state,
            command.state,
            command.agentId,
            command.agentId,
            cursorCreatedAt,
            cursorCreatedAt,
            cursorCreatedAt,
            cursorId,
            command.limit + 1,
          );
        return pageFromRows(
          z.array(agentDispatchRowSchema).parse(rows).map(agentDispatchFromRow),
          command.limit,
        );
      }),
    );
  }

  findDispatch(
    installationId: string,
    dispatchId: string,
    now: string,
  ): Promise<AgentDispatchRecord | null> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#readDispatchRowOrNull(installationId, dispatchId);
        if (row === null) return null;
        this.#applyLazyDispatchTransitions(row, now);
        return agentDispatchFromRow(
          this.#readDispatchRow(installationId, dispatchId),
        );
      }),
    );
  }

  observeAddressed(
    dispatchId: string,
    now: string,
  ): Promise<AgentDispatchRecord | null> {
    return Promise.resolve().then(() =>
      this.#transaction(() => {
        const row = this.#readAnyDispatchRowOrNull(dispatchId);
        if (row === null) return null;
        this.#stampAddressedWhenResolved(row, now);
        return agentDispatchFromRow(
          this.#readDispatchRow(row.installationId, dispatchId),
        );
      }),
    );
  }

  #requireClaimHolder(
    row: z.infer<typeof agentDispatchRowSchema>,
    agentId: string,
  ): void {
    if (row.agentId === agentId) return;
    throw new DispatchStateConflict({
      message: "The reporting agent does not hold this dispatch.",
    });
  }

  #failDispatch(dispatchId: string, reason: string, failedAt: string): void {
    this.#database
      .prepare(
        `UPDATE agent_dispatches
         SET state = 'failed', failed_at = ?, failure_reason = ?,
           updated_at = ?, claimed_at = NULL, lease_expires_at = NULL
         WHERE id = ?`,
      )
      .run(failedAt, reason, failedAt, dispatchId);
    // A permanent failure returns the annotations to the artifact surfaces.
    this.#bumpCommentRevisionForDispatch(dispatchId, failedAt);
    this.#clearDispatchMarkers(dispatchId, failedAt);
  }

  #clearDispatchMarkers(dispatchId: string, clearedAt: string): void {
    // Releasing the marker returns the thread to the default listings, so it
    // counts as a thread edit: an incremental `since` poller must see it back.
    this.#database
      .prepare(
        `UPDATE comment_threads SET dispatch_id = NULL, updated_at = ?
         WHERE dispatch_id = ?`,
      )
      .run(clearedAt, dispatchId);
  }

  /**
   * Reopening a thread returns it to the artifact surfaces. A marker whose
   * bundle already reached the agent has nothing left to hold: keeping it
   * would strand the reopened thread off every default listing and refuse
   * every later send, with no route that clears it.
   */
  #releaseSpentDispatchMarker(threadId: string): void {
    this.#database
      .prepare(
        `UPDATE comment_threads SET dispatch_id = NULL
         WHERE id = ? AND state = 'open' AND dispatch_id IN (
           SELECT id FROM agent_dispatches
           WHERE state IN ('delivered', 'addressed', 'failed', 'canceled')
         )`,
      )
      .run(threadId);
  }

  /**
   * The lazy transition set applied on the read path, in machine order:
   * an expired claim lease returns to queued, a queued dispatch whose agent
   * stopped polling fails as agent_unavailable, and a delivered dispatch
   * whose every bundle thread is resolved is stamped addressed once.
   */
  #applyLazyDispatchTransitions(
    row: z.infer<typeof agentDispatchRowSchema>,
    now: string,
  ): void {
    this.#database
      .prepare(
        `UPDATE agent_dispatches
         SET state = 'queued', claimed_at = NULL, lease_expires_at = NULL,
           updated_at = ?
         WHERE id = ? AND state = 'claimed' AND lease_expires_at < ?`,
      )
      .run(now, row.id, now);
    const failed = this.#database
      .prepare(
        `UPDATE agent_dispatches
         SET state = 'failed', failed_at = ?, failure_reason = 'agent_unavailable',
           updated_at = ?, claimed_at = NULL, lease_expires_at = NULL
         WHERE id = ? AND state = 'queued' AND NOT EXISTS (
           SELECT 1 FROM registered_agents a
           WHERE a.id = agent_dispatches.agent_id AND a.last_seen_at >= ?
         )`,
      )
      .run(
        now,
        now,
        row.id,
        isoBefore(now, agentUnavailableStalenessMilliseconds),
      );
    if (failed.changes === 1) {
      // The same permanent failure as #failDispatch: revision pollers must
      // see the released threads return to the artifact surfaces.
      this.#bumpCommentRevisionForDispatch(row.id, now);
      this.#clearDispatchMarkers(row.id, now);
      return;
    }
    this.#stampAddressedWhenResolved(row, now);
  }

  #applyLazyProjectTransitions(
    installationId: string,
    projectId: string,
    now: string,
  ): void {
    this.#database
      .prepare(
        `UPDATE agent_dispatches
         SET state = 'queued', claimed_at = NULL, lease_expires_at = NULL,
           updated_at = ?
         WHERE installation_id = ? AND project_id = ?
           AND state = 'claimed' AND lease_expires_at < ?`,
      )
      .run(now, installationId, projectId, now);
    const staleRows = this.#database
      .prepare(
        `SELECT d.id AS id FROM agent_dispatches d
         WHERE d.installation_id = ? AND d.project_id = ? AND d.state = 'queued'
           AND NOT EXISTS (
             SELECT 1 FROM registered_agents a
             WHERE a.id = d.agent_id AND a.last_seen_at >= ?
           )`,
      )
      .all(
        installationId,
        projectId,
        isoBefore(now, agentUnavailableStalenessMilliseconds),
      );
    for (const stale of z.array(z.object({id: z.string()})).parse(staleRows)) {
      this.#failDispatch(stale.id, "agent_unavailable", now);
    }
    const deliveredRows = this.#database
      .prepare(
        `${agentDispatchColumns}
         WHERE d.installation_id = ? AND d.project_id = ? AND d.state = 'delivered'`,
      )
      .all(installationId, projectId);
    for (const delivered of z.array(agentDispatchRowSchema).parse(deliveredRows)) {
      this.#stampAddressedWhenResolved(delivered, now);
    }
  }

  #stampAddressedWhenResolved(
    row: z.infer<typeof agentDispatchRowSchema>,
    now: string,
  ): void {
    if (row.state !== agentDispatchStates.delivered) return;
    const threadIds = threadIdsSchema.parse(JSON.parse(row.threadIdsJson));
    if (threadIds.length === 0) return;
    const placeholders = threadIds.map(() => "?").join(", ");
    const counted = countRowSchema.parse(
      this.#database
        .prepare(
          `SELECT COUNT(*) AS resolvedCount FROM comment_threads
           WHERE state = 'resolved' AND id IN (${placeholders})`,
        )
        .get(...threadIds),
    );
    if (counted.resolvedCount !== threadIds.length) return;
    // Thread resolution is the ground truth; the markers stay in place
    // because the threads are resolved and already invisible.
    this.#database
      .prepare(
        `UPDATE agent_dispatches
         SET state = 'addressed', addressed_at = ?, updated_at = ?
         WHERE id = ? AND state = 'delivered'`,
      )
      .run(now, now, row.id);
  }

  #readRegisteredAgentRow(
    installationId: string,
    agentId: string,
  ): RegisteredAgentRecord {
    const row = this.#database
      .prepare(
        `${registeredAgentColumns} WHERE installation_id = ? AND id = ?`,
      )
      .get(installationId, agentId);
    const agent = registeredAgentRowSchema.nullable().parse(row ?? null);
    if (agent === null) {
      throw new Error(
        `Registered agent ${agentId} was not found after a successful write.`,
      );
    }
    return agent;
  }

  #readDispatchRow(
    installationId: string,
    dispatchId: string,
  ): z.infer<typeof agentDispatchRowSchema> {
    const row = this.#readDispatchRowOrNull(installationId, dispatchId);
    if (row === null) {
      throw new Error(
        `Agent dispatch ${dispatchId} was not found after a successful write.`,
      );
    }
    return row;
  }

  #readDispatchRowOrNull(
    installationId: string,
    dispatchId: string,
  ): z.infer<typeof agentDispatchRowSchema> | null {
    const row = this.#database
      .prepare(
        `${agentDispatchColumns} WHERE d.installation_id = ? AND d.id = ?`,
      )
      .get(installationId, dispatchId);
    return agentDispatchRowSchema.nullable().parse(row ?? null);
  }

  #readAnyDispatchRowOrNull(
    dispatchId: string,
  ): z.infer<typeof agentDispatchRowSchema> | null {
    const row = this.#database
      .prepare(`${agentDispatchColumns} WHERE d.id = ?`)
      .get(dispatchId);
    return agentDispatchRowSchema.nullable().parse(row ?? null);
  }

  #readIdempotentDispatchRowOrNull(
    installationId: string,
    projectId: string,
    idempotencyKey: string,
  ): z.infer<typeof agentDispatchRowSchema> | null {
    const row = this.#database
      .prepare(
        `${agentDispatchColumns}
         WHERE d.installation_id = ? AND d.project_id = ?
           AND d.idempotency_key = ?`,
      )
      .get(installationId, projectId, idempotencyKey);
    return agentDispatchRowSchema.nullable().parse(row ?? null);
  }

  #requireReplyThread(
    command: DeleteCommentReply | UpdateCommentReply,
  ): z.infer<typeof commentThreadRowSchema> {
    const thread = this.#readThreadRowOrNull(
      command.projectId,
      command.artifactId,
      command.threadId,
    );
    if (thread === null) throw missingComment();
    const reply = this.#database
      .prepare("SELECT id FROM comment_replies WHERE id = ? AND thread_id = ?")
      .get(command.replyId, command.threadId);
    if (reply === undefined) throw missingComment();
    return thread;
  }

  #touchThread(threadId: string, updatedAt: string): void {
    this.#database
      .prepare("UPDATE comment_threads SET updated_at = ? WHERE id = ?")
      .run(updatedAt, threadId);
  }

  #bumpCommentRevision(artifactId: string, _at: string): void {
    this.#database
      .prepare(
        "UPDATE artifacts SET comment_revision = comment_revision + 1 WHERE id = ?",
      )
      .run(artifactId);
  }

  #bumpCommentRevisionForDispatch(dispatchId: string, _at: string): void {
    this.#database
      .prepare(`
        UPDATE artifacts
        SET comment_revision = comment_revision + 1
        WHERE id IN (
          SELECT DISTINCT artifact_id FROM comment_threads WHERE dispatch_id = ?
        )
      `)
      .run(dispatchId);
  }

  #bumpCommentRevisionForThreads(
    threadIds: readonly string[],
    _at: string,
  ): void {
    const placeholders = threadIds.map(() => "?").join(", ");
    this.#database
      .prepare(`
        UPDATE artifacts
        SET comment_revision = comment_revision + 1
        WHERE id IN (
          SELECT DISTINCT artifact_id FROM comment_threads WHERE id IN (${placeholders})
        )
      `)
      .run(...threadIds);
  }

  #readThreadRow(
    projectId: string,
    artifactId: string,
    threadId: string,
  ): z.infer<typeof commentThreadRowSchema> {
    const row = this.#readThreadRowOrNull(projectId, artifactId, threadId);
    if (row === null) {
      throw new Error(
        `Comment thread ${threadId} was not found after a successful write.`,
      );
    }
    return row;
  }

  #readThreadRowOrNull(
    projectId: string,
    artifactId: string,
    threadId: string,
  ): z.infer<typeof commentThreadRowSchema> | null {
    const row = this.#database
      .prepare(
        `${commentThreadColumns}
         WHERE t.id = ? AND t.project_id = ? AND t.artifact_id = ?`,
      )
      .get(threadId, projectId, artifactId);
    return commentThreadRowSchema.nullable().parse(row ?? null);
  }

  #readIdempotentThreadRowOrNull(
    projectId: string,
    idempotencyKey: string,
  ): z.infer<typeof commentThreadRowSchema> | null {
    const row = this.#database
      .prepare(
        `${commentThreadColumns}
         WHERE t.project_id = ? AND t.idempotency_key = ?`,
      )
      .get(projectId, idempotencyKey);
    return commentThreadRowSchema.nullable().parse(row ?? null);
  }

  #readReplyRow(replyId: string): z.infer<typeof commentReplyRowSchema> {
    const row = this.#database
      .prepare(`${commentReplyColumns} WHERE r.id = ?`)
      .get(replyId);
    const reply = commentReplyRowSchema.nullable().parse(row ?? null);
    if (reply === null) {
      throw new Error(
        `Comment reply ${replyId} was not found after a successful write.`,
      );
    }
    return reply;
  }

  #readIdempotentReplyRowOrNull(
    projectId: string,
    idempotencyKey: string,
  ): z.infer<typeof commentReplyRowSchema> | null {
    const row = this.#database
      .prepare(
        `${commentReplyColumns}
         WHERE r.project_id = ? AND r.idempotency_key = ?`,
      )
      .get(projectId, idempotencyKey);
    return commentReplyRowSchema.nullable().parse(row ?? null);
  }

  #addCommentTablesIfMissing(): void {
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS comment_threads (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT NOT NULL REFERENCES versions(id),
        path TEXT,
        anchor_json TEXT,
        body TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'resolved')),
        author_principal_id TEXT NOT NULL,
        author_principal_kind TEXT NOT NULL
          CHECK (author_principal_kind IN ('human', 'service')),
        author_display_name TEXT NOT NULL,
        author_authorized_by_principal_id TEXT,
        resolved_at TEXT,
        resolved_by_principal_id TEXT,
        resolved_by_principal_kind TEXT
          CHECK (
            resolved_by_principal_kind IS NULL
            OR resolved_by_principal_kind IN ('human', 'service')
          ),
        resolved_by_display_name TEXT,
        resolved_by_authorized_by_principal_id TEXT,
        idempotency_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (project_id, idempotency_key)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS comment_replies (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id),
        body TEXT NOT NULL,
        author_principal_id TEXT NOT NULL,
        author_principal_kind TEXT NOT NULL
          CHECK (author_principal_kind IN ('human', 'service')),
        author_display_name TEXT NOT NULL,
        author_authorized_by_principal_id TEXT,
        idempotency_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (project_id, idempotency_key)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS comment_threads_artifact_created
        ON comment_threads (artifact_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS comment_threads_version_created
        ON comment_threads (version_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS comment_threads_updated
        ON comment_threads (artifact_id, updated_at);
      CREATE INDEX IF NOT EXISTS comment_replies_thread_created
        ON comment_replies (thread_id, created_at, id);
    `);
  }

  #addAgentDispatchTablesIfMissing(): void {
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS registered_agents (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        connection_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        working_directory TEXT NOT NULL,
        agent_session_id TEXT,
        principal_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        capabilities_json TEXT,
        activity_state TEXT,
        activity_at TEXT,
        UNIQUE (installation_id, principal_id, connection_key)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS agent_dispatches (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        agent_id TEXT NOT NULL,
        agent_display_name TEXT NOT NULL,
        thread_ids_json TEXT NOT NULL,
        note TEXT,
        state TEXT NOT NULL CHECK (
          state IN ('queued', 'claimed', 'delivered', 'addressed', 'failed', 'canceled')
        ),
        sender_principal_id TEXT NOT NULL,
        sender_principal_kind TEXT NOT NULL
          CHECK (sender_principal_kind IN ('human', 'service')),
        sender_display_name TEXT NOT NULL,
        sender_authorized_by_principal_id TEXT,
        idempotency_key TEXT NOT NULL,
        claimed_at TEXT,
        lease_expires_at TEXT,
        delivered_at TEXT,
        addressed_at TEXT,
        failed_at TEXT,
        failure_reason TEXT,
        canceled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (installation_id, project_id, idempotency_key)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS agent_dispatches_claim
        ON agent_dispatches (agent_id, state, created_at, id);
      CREATE INDEX IF NOT EXISTS agent_dispatches_project_created
        ON agent_dispatches (project_id, created_at DESC, id DESC);
    `);
    if (!this.#tableColumns("comment_threads").includes("dispatch_id")) {
      this.#database.exec(
        "ALTER TABLE comment_threads ADD COLUMN dispatch_id TEXT REFERENCES agent_dispatches(id)",
      );
    }
    this.#database.exec(`
      CREATE INDEX IF NOT EXISTS comment_threads_dispatch
        ON comment_threads (dispatch_id);
    `);
  }

  /**
   * Rebuild `registered_agents` without the closed-set kind CHECK and with
   * the capability and activity columns. The kind is validated as a slug in
   * the application layer; the schema stops constraining it. Rows are
   * disposable liveness records, but they still copy across so a live agent
   * keeps its queued dispatches through the upgrade.
   */
  #widenRegisteredAgentsIfNeeded(): void {
    const row = this.#database
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'registered_agents'",
      )
      .get();
    const {sql} = z.object({sql: z.string()}).parse(row);
    if (sql.includes("capabilities_json")) return;
    this.#transaction(() => {
      this.#database.exec(`
        CREATE TABLE registered_agents_next (
          id TEXT PRIMARY KEY,
          installation_id TEXT NOT NULL,
          connection_key TEXT NOT NULL,
          display_name TEXT NOT NULL,
          kind TEXT NOT NULL,
          working_directory TEXT NOT NULL,
          agent_session_id TEXT,
          principal_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          capabilities_json TEXT,
          activity_state TEXT,
          activity_at TEXT,
          UNIQUE (installation_id, principal_id, connection_key)
        ) STRICT;
        INSERT INTO registered_agents_next (
          id, installation_id, connection_key, display_name, kind,
          working_directory, agent_session_id, principal_id,
          created_at, last_seen_at
        ) SELECT
          id, installation_id, connection_key, display_name, kind,
          working_directory, agent_session_id, principal_id,
          created_at, last_seen_at
        FROM registered_agents;
        DROP TABLE registered_agents;
        ALTER TABLE registered_agents_next RENAME TO registered_agents;
      `);
    });
  }

  #migrate(installationId: string): void {
    const previousSchemaVersion = z.object({
      user_version: z.number().int().nonnegative(),
    }).parse(this.#database.prepare("PRAGMA user_version").get()).user_version;
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        archived_at TEXT
      ) STRICT;

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        name TEXT NOT NULL,
        search_name TEXT NOT NULL,
        access_setting TEXT NOT NULL CHECK (access_setting IN ('account_required', 'public_link')),
        current_version_id TEXT,
        comment_revision INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        deleted_at TEXT
      ) STRICT;

      CREATE TABLE IF NOT EXISTS versions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        number INTEGER NOT NULL CHECK (number > 0),
        manifest_digest TEXT NOT NULL,
        entry_path TEXT NOT NULL,
        routing_mode TEXT NOT NULL CHECK (routing_mode IN ('static', 'spa')),
        content_token TEXT NOT NULL UNIQUE,
        publisher_principal_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (artifact_id, number)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS manifest_entries (
        version_id TEXT NOT NULL REFERENCES versions(id),
        path TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size >= 0),
        media_type TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        disposition TEXT NOT NULL CHECK (disposition IN ('inline', 'attachment')),
        PRIMARY KEY (version_id, path)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS artifact_tags (
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        tag TEXT NOT NULL,
        PRIMARY KEY (artifact_id, tag)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS idempotency_records (
        project_id TEXT NOT NULL REFERENCES projects(id),
        idempotency_key TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT NOT NULL REFERENCES versions(id),
        operation TEXT NOT NULL DEFAULT 'publish' CHECK (operation IN ('publish', 'restore', 'change_access', 'change_tags', 'delete')),
        access_setting TEXT CHECK (access_setting IS NULL OR access_setting IN ('account_required', 'public_link')),
        tags_json TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, idempotency_key)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS actions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT NOT NULL REFERENCES versions(id),
        action TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authorized_by_principal_id TEXT,
        idempotency_key TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS staged_uploads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        principal_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'committed')),
        manifest_digest TEXT NOT NULL,
        entry_path TEXT NOT NULL,
        routing_mode TEXT NOT NULL CHECK (routing_mode IN ('static', 'spa')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        committed_version_id TEXT REFERENCES versions(id),
        idempotency_key TEXT,
        preparation_state TEXT NOT NULL DEFAULT 'none' CHECK (preparation_state IN ('none', 'claimed', 'prepared')),
        preparation_attempts INTEGER NOT NULL DEFAULT 0,
        preparation_lease_expires_at TEXT,
        prepared_at TEXT,
        cleanup_claimed_at TEXT,
        CHECK (
          (status = 'open' AND committed_version_id IS NULL)
          OR (status = 'committed' AND committed_version_id IS NOT NULL)
        )
      ) STRICT;

      CREATE TABLE IF NOT EXISTS staged_upload_files (
        upload_id TEXT NOT NULL REFERENCES staged_uploads(id),
        storage_token TEXT NOT NULL UNIQUE,
        path TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size >= 0),
        media_type TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        disposition TEXT NOT NULL CHECK (disposition IN ('inline', 'attachment')),
        uploaded_at TEXT,
        installed_at TEXT,
        PRIMARY KEY (upload_id, path)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS prepared_manifest_entries (
        upload_id TEXT NOT NULL REFERENCES staged_uploads(id),
        path TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size >= 0),
        media_type TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        disposition TEXT NOT NULL CHECK (disposition IN ('inline', 'attachment')),
        PRIMARY KEY (upload_id, path)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS content_bootstraps (
        token_digest TEXT PRIMARY KEY,
        principal_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT NOT NULL REFERENCES versions(id),
        content_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT
      ) STRICT;

      CREATE TABLE IF NOT EXISTS content_sessions (
        token_digest TEXT PRIMARY KEY,
        principal_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT NOT NULL REFERENCES versions(id),
        content_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS git_history_provider_identity (
        installation_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider = 'cloudflare-artifacts'),
        account_id TEXT NOT NULL,
        namespace TEXT NOT NULL,
        activated_at TEXT NOT NULL,
        UNIQUE (provider, account_id, namespace)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS git_history_project_settings (
        project_id TEXT PRIMARY KEY REFERENCES projects(id),
        installation_id TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        file_copy_limit_bytes INTEGER NOT NULL DEFAULT 10485760,
        version_copy_limit_bytes INTEGER NOT NULL DEFAULT 52428800,
        maximum_copied_files INTEGER NOT NULL DEFAULT ${defaultGitHistoryMaximumCopiedFiles},
        storage_budget_bytes INTEGER,
        updated_by_principal_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS versions_artifact_id
        ON versions (artifact_id, number);
      CREATE INDEX IF NOT EXISTS artifacts_active_created
        ON artifacts (deleted_at, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS artifact_tags_tag_artifact
        ON artifact_tags (tag, artifact_id);
      CREATE INDEX IF NOT EXISTS actions_artifact_created
        ON actions (artifact_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS manifest_entries_sha256
        ON manifest_entries (sha256);
      CREATE INDEX IF NOT EXISTS staged_uploads_expiry
        ON staged_uploads (status, expires_at);
      CREATE INDEX IF NOT EXISTS content_bootstraps_expiry
        ON content_bootstraps (expires_at, consumed_at);
      CREATE INDEX IF NOT EXISTS content_sessions_expiry
        ON content_sessions (expires_at);
    `);
    this.#addVersionPublisherColumnIfMissing();
    this.#addActionAuthorizerColumnIfMissing();
    this.#addIdempotencyOperationColumnsIfMissing();
    this.#addTagIdempotencyOperationIfMissing();
    this.#addProjectScopeIfMissing(installationId);
    this.#addRenameIdempotencyOperationIfMissing();
    if (previousSchemaVersion < 12) {
      this.#addArtifactSearchNameIfMissing();
    }
    this.#addSpaRoutingModeIfMissing();
    this.#addCommentTablesIfMissing();
    this.#addAgentDispatchTablesIfMissing();
    this.#widenRegisteredAgentsIfNeeded();
    this.#addSourceBindingColumnsIfMissing();
    this.#addGitHistoryMirrorTablesIfMissing();
    this.#addStagedUploadIdempotencyKeyIfMissing();
    this.#addArtifactCommentRevisionIfMissing();
    this.#addStagedUploadPreparationColumnsIfMissing();
    this.#database.exec(`
      CREATE INDEX IF NOT EXISTS projects_active_created
        ON projects (archived_at, created_at, id);
    `);
    this.#addInstallationActivityLogIfMissing();
    this.#widenActionKindsIfNeeded();
    this.#database.exec(`
      CREATE INDEX IF NOT EXISTS actions_subject
        ON actions (subject_id, created_at DESC, id DESC)
        WHERE subject_id IS NOT NULL;
    `);
    this.#addContentVariantsTableIfMissing();
    this.#addLayeredProjectAccessIfMissing();
    this.#addCandidateVersionsIfMissing();
    this.#database.exec(reviewTable);
    this.#database.exec(`PRAGMA user_version = ${requiredSqliteSchemaVersion};`);
  }

  // CND-001: every existing version is mainline. A candidate records the base
  // it was staged on, and the trigger keeps current on accepted history even if
  // a future write path forgets the state check (CND-003).
  #addCandidateVersionsIfMissing(): void {
    this.#transaction(() => {
      const columns = this.#tableColumns("versions");
      if (!columns.includes("state")) {
        this.#database.exec(`ALTER TABLE versions ADD COLUMN state TEXT NOT NULL DEFAULT 'mainline'
          CHECK (state IN (${versionStateSqlList}))`);
      }
      if (!columns.includes("base_version_id")) {
        this.#database.exec(
          "ALTER TABLE versions ADD COLUMN base_version_id TEXT REFERENCES versions(id)",
        );
      }
      this.#database.exec(`
        CREATE TRIGGER IF NOT EXISTS artifacts_current_version_accepted
        BEFORE UPDATE OF current_version_id ON artifacts
        WHEN NEW.current_version_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM versions
          WHERE id = NEW.current_version_id
            AND state NOT IN (${acceptedVersionStateSqlList})
        )
        BEGIN
          SELECT RAISE(ABORT, 'current version must be accepted history');
        END;
      `);
      const {sql} = z.object({sql: z.string()}).parse(this.#database.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'idempotency_records'",
      ).get());
      if (sql.includes("'promote'")) return;
      this.#database.exec(`
        CREATE TABLE idempotency_records_candidates (
          project_id TEXT NOT NULL REFERENCES projects(id),
          idempotency_key TEXT NOT NULL,
          input_digest TEXT NOT NULL,
          artifact_id TEXT NOT NULL REFERENCES artifacts(id),
          version_id TEXT NOT NULL REFERENCES versions(id),
          operation TEXT NOT NULL DEFAULT 'publish'
            CHECK (operation IN ('publish', 'restore', 'change_access', 'change_tags', 'rename', 'delete', 'promote', 'reject')),
          access_setting TEXT CHECK (access_setting IS NULL OR access_setting IN ('account_required', 'public_link')),
          tags_json TEXT,
          created_at TEXT NOT NULL,
          PRIMARY KEY (project_id, idempotency_key)
        ) STRICT;
        INSERT INTO idempotency_records_candidates SELECT project_id, idempotency_key,
          input_digest, artifact_id, version_id, operation, access_setting, tags_json, created_at
          FROM idempotency_records;
        DROP TABLE idempotency_records;
        ALTER TABLE idempotency_records_candidates RENAME TO idempotency_records;
      `);
    });
  }

  // ADR 0033: existing projects stay open to every member at the editor role,
  // which is exactly what members could do before project access existed.
  #addLayeredProjectAccessIfMissing(): void {
    const projectColumns = this.#tableColumns("projects");
    for (const {column, sql} of sqliteProjectAccessColumns) {
      if (!projectColumns.includes(column)) this.#database.exec(sql);
    }
    for (const statement of sqliteAccessTableStatements) this.#database.exec(statement);
    for (const statement of sqliteShareLinkTableStatements) this.#database.exec(statement);
  }


  #addContentVariantsTableIfMissing(): void {
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS content_variants (
        installation_id TEXT NOT NULL,
        source_sha256 TEXT NOT NULL,
        coding TEXT NOT NULL CHECK (coding = 'br'),
        encoder_id TEXT NOT NULL,
        variant_sha256 TEXT NOT NULL,
        variant_size INTEGER NOT NULL CHECK (variant_size >= 0),
        created_at TEXT NOT NULL,
        PRIMARY KEY (installation_id, source_sha256, coding, encoder_id)
      ) STRICT;
    `);
  }

  #addArtifactSearchNameIfMissing(): void {
    if (!this.#tableColumns("artifacts").includes("search_name")) {
      this.#database.exec("ALTER TABLE artifacts ADD COLUMN search_name TEXT");
    }
    const rows = z.array(z.object({id: z.string(), name: z.string()})).parse(
      this.#database.prepare(
        "SELECT id, name FROM artifacts WHERE search_name IS NULL",
      ).all(),
    );
    const update = this.#database.prepare(
      "UPDATE artifacts SET search_name = ? WHERE id = ?",
    );
    this.#transaction(() => {
      for (const row of rows) {
        update.run(normalizeArtifactSearchText(row.name), row.id);
      }
    });
  }

  #addGitHistoryMirrorTablesIfMissing(): void {
    const settingColumns = this.#tableColumns("git_history_project_settings");
    if (!settingColumns.includes("file_copy_limit_bytes")) {
      this.#database.exec(
        "ALTER TABLE git_history_project_settings ADD COLUMN file_copy_limit_bytes INTEGER NOT NULL DEFAULT 10485760",
      );
    }
    if (!settingColumns.includes("version_copy_limit_bytes")) {
      this.#database.exec(
        "ALTER TABLE git_history_project_settings ADD COLUMN version_copy_limit_bytes INTEGER NOT NULL DEFAULT 52428800",
      );
    }
    if (!settingColumns.includes("maximum_copied_files")) {
      this.#database.exec(
        `ALTER TABLE git_history_project_settings
          ADD COLUMN maximum_copied_files INTEGER NOT NULL
          DEFAULT ${defaultGitHistoryMaximumCopiedFiles}`,
      );
    }
    if (!settingColumns.includes("storage_budget_bytes")) {
      this.#database.exec(
        "ALTER TABLE git_history_project_settings ADD COLUMN storage_budget_bytes INTEGER",
      );
    }
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS git_history_repositories (
        artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id),
        installation_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        provider TEXT NOT NULL CHECK (provider = 'cloudflare-artifacts'),
        repository_name TEXT NOT NULL,
        remote_url TEXT NOT NULL,
        default_branch TEXT NOT NULL CHECK (default_branch = 'main'),
        status TEXT NOT NULL CHECK (status IN ('provisioned', 'deleting', 'deleted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (installation_id, repository_name)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS git_history_jobs (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT REFERENCES versions(id),
        kind TEXT NOT NULL CHECK (kind IN ('mirror-version', 'delete-repository')),
        state TEXT NOT NULL CHECK (state IN ('queued', 'claimed', 'done')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        file_copy_limit_bytes INTEGER,
        version_copy_limit_bytes INTEGER,
        maximum_copied_files INTEGER,
        storage_budget_bytes INTEGER,
        copy_policy_digest TEXT,
        lease_expires_at TEXT,
        available_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (
          (kind = 'mirror-version' AND version_id IS NOT NULL
            AND file_copy_limit_bytes IS NOT NULL
            AND version_copy_limit_bytes IS NOT NULL
            AND maximum_copied_files IS NOT NULL
            AND copy_policy_digest IS NOT NULL)
          OR (kind = 'delete-repository' AND version_id IS NULL)
        )
      ) STRICT;

      CREATE TABLE IF NOT EXISTS git_history_mappings (
        installation_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id),
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT NOT NULL REFERENCES versions(id),
        repository_name TEXT NOT NULL,
        commit_id TEXT NOT NULL,
        attempts INTEGER NOT NULL CHECK (attempts > 0),
        copied_bytes INTEGER NOT NULL CHECK (copied_bytes >= 0),
        status TEXT NOT NULL CHECK (status IN ('recorded', 'deleted')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (installation_id, project_id, artifact_id, version_id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS git_history_budget_reservations (
        job_id TEXT PRIMARY KEY REFERENCES git_history_jobs(id),
        installation_id TEXT NOT NULL,
        logical_bytes INTEGER NOT NULL CHECK (logical_bytes >= 0),
        state TEXT NOT NULL CHECK (state IN ('reserved', 'committed', 'released')),
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS git_history_jobs_ready
        ON git_history_jobs (installation_id, state, available_at, created_at);
      CREATE INDEX IF NOT EXISTS git_history_jobs_artifact
        ON git_history_jobs (installation_id, artifact_id, state);
      CREATE INDEX IF NOT EXISTS git_history_jobs_version
        ON git_history_jobs (installation_id, version_id);
      CREATE INDEX IF NOT EXISTS git_history_mappings_artifact
        ON git_history_mappings (installation_id, artifact_id, status);
    `);
  }

  #addStagedUploadIdempotencyKeyIfMissing(): void {
    const columns = this.#tableColumns("staged_uploads");
    if (!columns.includes("idempotency_key")) {
      this.#database.exec(
        "ALTER TABLE staged_uploads ADD COLUMN idempotency_key TEXT",
      );
    }
    this.#database.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS staged_uploads_idempotency
        ON staged_uploads (project_id, principal_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL
    `);
  }

  #addArtifactCommentRevisionIfMissing(): void {
    const columns = this.#tableColumns("artifacts");
    if (!columns.includes("comment_revision")) {
      this.#database.exec(`
        ALTER TABLE artifacts ADD COLUMN comment_revision INTEGER NOT NULL DEFAULT 0
      `);
    }
  }

  #addStagedUploadPreparationColumnsIfMissing(): void {
    const uploadColumns = this.#tableColumns("staged_uploads");
    if (!uploadColumns.includes("preparation_state")) {
      this.#database.exec(`
        ALTER TABLE staged_uploads ADD COLUMN preparation_state TEXT NOT NULL DEFAULT 'none'
          CHECK (preparation_state IN ('none', 'claimed', 'prepared'))
      `);
    }
    if (!uploadColumns.includes("preparation_attempts")) {
      this.#database.exec(`
        ALTER TABLE staged_uploads ADD COLUMN preparation_attempts INTEGER NOT NULL DEFAULT 0
      `);
    }
    if (!uploadColumns.includes("preparation_lease_expires_at")) {
      this.#database.exec(
        "ALTER TABLE staged_uploads ADD COLUMN preparation_lease_expires_at TEXT",
      );
    }
    if (!uploadColumns.includes("prepared_at")) {
      this.#database.exec("ALTER TABLE staged_uploads ADD COLUMN prepared_at TEXT");
    }
    if (!uploadColumns.includes("cleanup_claimed_at")) {
      this.#database.exec(
        "ALTER TABLE staged_uploads ADD COLUMN cleanup_claimed_at TEXT",
      );
    }
    if (!uploadColumns.includes("staging_cleaned_at")) {
      this.#database.exec("ALTER TABLE staged_uploads ADD COLUMN staging_cleaned_at TEXT");
    }
    const fileColumns = this.#tableColumns("staged_upload_files");
    if (!fileColumns.includes("staging_cleaned_at")) {
      this.#database.exec("ALTER TABLE staged_upload_files ADD COLUMN staging_cleaned_at TEXT");
    }
    this.#database.exec("CREATE INDEX IF NOT EXISTS committed_staging_cleanup ON staged_uploads(status, staging_cleaned_at, expires_at)");
    if (!fileColumns.includes("installed_at")) {
      this.#database.exec("ALTER TABLE staged_upload_files ADD COLUMN installed_at TEXT");
    }
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS prepared_manifest_entries (
        upload_id TEXT NOT NULL REFERENCES staged_uploads(id),
        path TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size >= 0),
        media_type TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        disposition TEXT NOT NULL CHECK (disposition IN ('inline', 'attachment')),
        PRIMARY KEY (upload_id, path)
      ) STRICT
    `);
  }

  // One nullable column group on the artifact record carries every linked
  // artifact's source binding. The group is all NULL for an ordinary artifact
  // and completely populated for a linked one; SQLite cannot add a table check
  // after the fact, so the last added column carries the group constraint.
  #addSourceBindingColumnsIfMissing(): void {
    if (this.#tableColumns("artifacts").includes("source_path")) return;
    this.#transaction(() => {
      this.#database.exec(`
        ALTER TABLE artifacts ADD COLUMN source_path TEXT;
        ALTER TABLE artifacts ADD COLUMN source_fingerprint TEXT;
        ALTER TABLE artifacts ADD COLUMN source_status TEXT CHECK (
          source_status IS NULL
          OR source_status IN ('in-sync', 'modified', 'missing', 'unreadable')
        );
        ALTER TABLE artifacts ADD COLUMN source_verified_at TEXT CHECK (
          (
            source_path IS NULL
            AND source_fingerprint IS NULL
            AND source_status IS NULL
            AND source_verified_at IS NULL
          ) OR (
            source_path IS NOT NULL
            AND source_fingerprint IS NOT NULL
            AND source_status IS NOT NULL
            AND source_verified_at IS NOT NULL
          )
        );
      `);
    });
  }

  #addSpaRoutingModeIfMissing(): void {
    const rows = this.#database.prepare(
      `SELECT name, sql FROM sqlite_schema
       WHERE type = 'table' AND name IN ('versions', 'staged_uploads')`,
    ).all();
    const schemas = z.array(z.object({name: z.string(), sql: z.string()})).parse(rows);
    if (schemas.every(({sql}) => sql.includes("'spa'"))) return;

    this.#database.exec("PRAGMA foreign_keys = OFF;");
    try {
      this.#database.exec(`
        BEGIN IMMEDIATE;

        DROP TRIGGER IF EXISTS artifacts_project_insert;
        DROP TRIGGER IF EXISTS artifacts_project_update;
        DROP TRIGGER IF EXISTS artifacts_current_version_update;
        DROP TRIGGER IF EXISTS staged_uploads_project_insert;
        DROP TRIGGER IF EXISTS staged_uploads_project_update;
        DROP TRIGGER IF EXISTS versions_project_insert;
        DROP TRIGGER IF EXISTS versions_project_update;
        DROP TRIGGER IF EXISTS actions_project_insert;
        DROP TRIGGER IF EXISTS actions_project_update;
        DROP TRIGGER IF EXISTS idempotency_project_insert;
        DROP TRIGGER IF EXISTS idempotency_project_update;
        DROP TRIGGER IF EXISTS content_bootstrap_project_insert;
        DROP TRIGGER IF EXISTS content_bootstrap_project_update;
        DROP TRIGGER IF EXISTS content_session_project_insert;
        DROP TRIGGER IF EXISTS content_session_project_update;

        CREATE TABLE versions_next (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id),
          artifact_id TEXT NOT NULL REFERENCES artifacts(id),
          number INTEGER NOT NULL CHECK (number > 0),
          manifest_digest TEXT NOT NULL,
          entry_path TEXT NOT NULL,
          routing_mode TEXT NOT NULL CHECK (routing_mode IN ('static', 'spa')),
          content_token TEXT NOT NULL UNIQUE,
          publisher_principal_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (artifact_id, number)
        ) STRICT;
        INSERT INTO versions_next (
          id, project_id, artifact_id, number, manifest_digest, entry_path,
          routing_mode, content_token, publisher_principal_id, created_at
        ) SELECT
          id, project_id, artifact_id, number, manifest_digest, entry_path,
          routing_mode, content_token, publisher_principal_id, created_at
        FROM versions;
        DROP TABLE versions;
        ALTER TABLE versions_next RENAME TO versions;

        CREATE TABLE staged_uploads_next (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id),
          principal_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('open', 'committed')),
          manifest_digest TEXT NOT NULL,
          entry_path TEXT NOT NULL,
          routing_mode TEXT NOT NULL CHECK (routing_mode IN ('static', 'spa')),
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          committed_version_id TEXT REFERENCES versions(id),
          CHECK (
            (status = 'open' AND committed_version_id IS NULL)
            OR (status = 'committed' AND committed_version_id IS NOT NULL)
          )
        ) STRICT;
        INSERT INTO staged_uploads_next (
          id, project_id, principal_id, status, manifest_digest, entry_path,
          routing_mode, created_at, expires_at, committed_version_id
        ) SELECT
          id, project_id, principal_id, status, manifest_digest, entry_path,
          routing_mode, created_at, expires_at, committed_version_id
        FROM staged_uploads;
        DROP TABLE staged_uploads;
        ALTER TABLE staged_uploads_next RENAME TO staged_uploads;
      `);
      // Restore the guards this rebuild dropped before the rebuild commits, so
      // the first process after the upgrade already enforces project scope.
      this.#database.exec(projectScopeGuardsSql);
      this.#database.exec("COMMIT;");
    } catch (cause) {
      this.#database.exec("ROLLBACK;");
      throw cause;
    } finally {
      this.#database.exec("PRAGMA foreign_keys = ON;");
    }
    const failures = this.#database.prepare("PRAGMA foreign_key_check").all();
    if (failures.length > 0) {
      throw new Error("SQLite routing migration produced invalid foreign keys.");
    }
  }

  #addTagIdempotencyOperationIfMissing(): void {
    const row = this.#database
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'idempotency_records'",
      )
      .get();
    const {sql} = z.object({sql: z.string()}).parse(row);
    if (sql.includes("'change_tags'")) return;
    this.#transaction(() => {
      this.#database.exec(`
        CREATE TABLE idempotency_records_next (
          idempotency_key TEXT PRIMARY KEY,
          input_digest TEXT NOT NULL,
          artifact_id TEXT NOT NULL REFERENCES artifacts(id),
          version_id TEXT NOT NULL REFERENCES versions(id),
          operation TEXT NOT NULL DEFAULT 'publish' CHECK (operation IN ('publish', 'restore', 'change_access', 'change_tags', 'delete')),
          access_setting TEXT CHECK (access_setting IS NULL OR access_setting IN ('account_required', 'public_link')),
          tags_json TEXT,
          created_at TEXT NOT NULL
        ) STRICT;

        INSERT INTO idempotency_records_next (
          idempotency_key, input_digest, artifact_id, version_id,
          operation, access_setting, tags_json, created_at
        )
        SELECT
          idempotency_key, input_digest, artifact_id, version_id,
          operation, access_setting, tags_json, created_at
        FROM idempotency_records;

        DROP TABLE idempotency_records;
        ALTER TABLE idempotency_records_next RENAME TO idempotency_records;
      `);
    });
  }

  #addRenameIdempotencyOperationIfMissing(): void {
    const {sql} = z.object({sql: z.string()}).parse(this.#database.prepare(
      "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'idempotency_records'",
    ).get());
    if (sql.includes("'rename'")) return;
    this.#transaction(() => this.#database.exec(`
      CREATE TABLE idempotency_records_renamed (
        project_id TEXT NOT NULL REFERENCES projects(id),
        idempotency_key TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version_id TEXT NOT NULL REFERENCES versions(id),
        operation TEXT NOT NULL DEFAULT 'publish'
          CHECK (operation IN ('publish', 'restore', 'change_access', 'change_tags', 'rename', 'delete')),
        access_setting TEXT CHECK (access_setting IS NULL OR access_setting IN ('account_required', 'public_link')),
        tags_json TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, idempotency_key)
      ) STRICT;
      INSERT INTO idempotency_records_renamed SELECT project_id, idempotency_key,
        input_digest, artifact_id, version_id, operation, access_setting, tags_json, created_at
        FROM idempotency_records;
      DROP TABLE idempotency_records;
      ALTER TABLE idempotency_records_renamed RENAME TO idempotency_records;
    `));
  }

  #addProjectScopeIfMissing(installationId: string): void {
    this.#transaction(() => {
      this.#database.prepare(`
        INSERT OR IGNORE INTO projects (
          id, installation_id, name, created_at, archived_at
        )
        SELECT ?, ?, ?,
          COALESCE(MIN(created_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          NULL
        FROM artifacts
      `).run(defaultProjectId, installationId, defaultProjectName);

      if (!this.#tableColumns("artifacts").includes("project_id")) {
        this.#database.exec(
          `ALTER TABLE artifacts ADD COLUMN project_id TEXT NOT NULL DEFAULT '${defaultProjectId}'`,
        );
      }
      if (!this.#tableColumns("versions").includes("project_id")) {
        this.#database.exec(
          `ALTER TABLE versions ADD COLUMN project_id TEXT NOT NULL DEFAULT '${defaultProjectId}'`,
        );
      }
      if (!this.#tableColumns("actions").includes("project_id")) {
        this.#database.exec(
          `ALTER TABLE actions ADD COLUMN project_id TEXT NOT NULL DEFAULT '${defaultProjectId}'`,
        );
      }
      if (!this.#tableColumns("staged_uploads").includes("project_id")) {
        this.#database.exec(
          `ALTER TABLE staged_uploads ADD COLUMN project_id TEXT NOT NULL DEFAULT '${defaultProjectId}'`,
        );
      }
      if (!this.#tableColumns("content_bootstraps").includes("project_id")) {
        this.#database.exec(
          `ALTER TABLE content_bootstraps ADD COLUMN project_id TEXT NOT NULL DEFAULT '${defaultProjectId}'`,
        );
      }
      if (!this.#tableColumns("content_sessions").includes("project_id")) {
        this.#database.exec(
          `ALTER TABLE content_sessions ADD COLUMN project_id TEXT NOT NULL DEFAULT '${defaultProjectId}'`,
        );
      }
      if (!this.#tableColumns("idempotency_records").includes("project_id")) {
        this.#database.exec(`
          CREATE TABLE idempotency_records_projected (
            project_id TEXT NOT NULL REFERENCES projects(id),
            idempotency_key TEXT NOT NULL,
            input_digest TEXT NOT NULL,
            artifact_id TEXT NOT NULL REFERENCES artifacts(id),
            version_id TEXT NOT NULL REFERENCES versions(id),
            operation TEXT NOT NULL DEFAULT 'publish'
              CHECK (operation IN ('publish', 'restore', 'change_access', 'change_tags', 'delete')),
            access_setting TEXT
              CHECK (access_setting IS NULL OR access_setting IN ('account_required', 'public_link')),
            tags_json TEXT,
            created_at TEXT NOT NULL,
            PRIMARY KEY (project_id, idempotency_key)
          ) STRICT;

          INSERT INTO idempotency_records_projected (
            project_id, idempotency_key, input_digest, artifact_id, version_id,
            operation, access_setting, tags_json, created_at
          )
          SELECT
            '${defaultProjectId}', idempotency_key, input_digest, artifact_id,
            version_id, operation, access_setting, tags_json, created_at
          FROM idempotency_records;

          DROP TABLE idempotency_records;
          ALTER TABLE idempotency_records_projected
            RENAME TO idempotency_records;
        `);
      }

      this.#database.exec(projectScopeGuardsSql);
    });
  }

  #addActionAuthorizerColumnIfMissing(): void {
    const columns = this.#tableColumns("actions");
    if (columns.includes("authorized_by_principal_id")) return;
    this.#database.exec(
      "ALTER TABLE actions ADD COLUMN authorized_by_principal_id TEXT",
    );
  }

  #addIdempotencyOperationColumnsIfMissing(): void {
    const columns = this.#tableColumns("idempotency_records");
    if (!columns.includes("operation")) {
      this.#database.exec(
        "ALTER TABLE idempotency_records ADD COLUMN operation TEXT NOT NULL DEFAULT 'publish' CHECK (operation IN ('publish', 'restore', 'change_access', 'delete'))",
      );
    }
    if (!columns.includes("access_setting")) {
      this.#database.exec(
        "ALTER TABLE idempotency_records ADD COLUMN access_setting TEXT CHECK (access_setting IS NULL OR access_setting IN ('account_required', 'public_link'))",
      );
    }
    if (!columns.includes("tags_json")) {
      this.#database.exec(
        "ALTER TABLE idempotency_records ADD COLUMN tags_json TEXT",
      );
    }
  }

  #addVersionPublisherColumnIfMissing(): void {
    const columns = this.#tableColumns("versions");
    if (columns.includes("publisher_principal_id")) return;
    this.#database.exec(
      "ALTER TABLE versions ADD COLUMN publisher_principal_id TEXT NOT NULL DEFAULT 'local-api-token'",
    );
  }

  /**
   * Copy `actions` into the activity-log shape and recover recorded activity
   * in one IMMEDIATE transaction. The copy-check table aborts the transaction
   * unless every legacy row arrived unchanged; a crash before COMMIT leaves
   * the legacy table untouched, and the column guard retries next start.
   */
  #addInstallationActivityLogIfMissing(): void {
    if (this.#tableColumns("actions").includes("subject_id")) return;
    const identity = this.#tableExists("installation_members") &&
      this.#tableExists("managed_api_keys");
    try {
      this.#transaction(() => {
        // Another process on this file may have migrated between the check above and this lock.
        if (this.#tableColumns("actions").includes("subject_id")) return;
        for (const statement of [
          ...sqliteActionsRebuildStatements({strict: true}),
          ...sqliteActionTriggerStatements,
          ...sqliteActivityRecoveryStatements({identity}),
        ]) {
          this.#database.exec(statement);
        }
      });
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`SQLite migration installation_activity_log failed: ${detail}`, {cause});
    }
  }

  /** Rebuild `actions` when a newer build added action kinds its CHECK refuses. */
  #widenActionKindsIfNeeded(): void {
    const tableSql = (): string => z.object({sql: z.string()}).parse(this.#database
      .prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'actions'")
      .get()).sql;
    if (sqliteActionsTableAcceptsEveryKind(tableSql())) return;
    try {
      this.#transaction(() => {
        // Another process on this file may have widened between the check above and this lock.
        if (sqliteActionsTableAcceptsEveryKind(tableSql())) return;
        for (const statement of [
          ...sqliteActionsWidenStatements({strict: true}),
          ...sqliteActionTriggerStatements,
        ]) {
          this.#database.exec(statement);
        }
      });
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`SQLite migration widen_action_kinds failed: ${detail}`, {cause});
    }
  }

  #tableExists(table: string): boolean {
    return this.#database
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get(table) !== undefined;
  }

  #tableColumns(
    table:
      | "actions"
      | "artifacts"
      | "comment_threads"
      | "content_bootstraps"
      | "content_sessions"
      | "git_history_project_settings"
      | "idempotency_records"
      | "projects"
      | "staged_upload_files"
      | "staged_uploads"
      | "versions",
  ): readonly string[] {
    const rows = this.#database.prepare(`PRAGMA table_info(${table})`).all();
    const columns = z.array(z.object({name: z.string()})).parse(rows);
    return columns.map((column) => column.name);
  }

  #readStagedUpload(
    projectId: string,
    uploadId: string,
    principalId: string,
  ): StagedUpload {
    const upload = this.#readStagedUploadOrNull(projectId, uploadId, principalId);
    if (upload === null) {
      throw new Error(`Staged upload ${uploadId} was not found after a successful write.`);
    }
    return upload;
  }

  #readStagedUploadOrNull(
    projectId: string,
    uploadId: string,
    principalId: string,
  ): StagedUpload | null {
    const row = this.#database
      .prepare(
        `SELECT
          id AS id,
          project_id AS projectId,
          principal_id AS principalId,
          status AS status,
          manifest_digest AS manifestDigest,
          entry_path AS entryPath,
          routing_mode AS routingMode,
          created_at AS createdAt,
          expires_at AS expiresAt,
          committed_version_id AS committedVersionId,
          idempotency_key AS idempotencyKey,
          preparation_state AS preparationState,
          preparation_attempts AS preparationAttempts,
          preparation_lease_expires_at AS preparationLeaseExpiresAt,
          prepared_at AS preparedAt
        FROM staged_uploads
        WHERE project_id = ? AND id = ? AND principal_id = ?`,
      )
      .get(projectId, uploadId, principalId);
    const header = stagedUploadRowSchema.nullable().parse(row ?? null);
    if (header === null) return null;
    return this.#readStagedUploadByHeader(header);
  }

  #readStagedUploadByHeader(
    header: z.infer<typeof stagedUploadRowSchema>,
  ): StagedUpload {
    const fileRows = this.#database
      .prepare(
        `SELECT
          storage_token AS storageToken,
          path AS path,
          size AS size,
          media_type AS mediaType,
          sha256 AS sha256,
          disposition AS disposition,
          uploaded_at AS uploadedAt,
          installed_at AS installedAt
        FROM staged_upload_files
        WHERE upload_id = ?
        ORDER BY path`,
      )
      .all(header.id);
    const parsedFiles = z.array(stagedUploadFileRowSchema).parse(fileRows);
    const manifest = createManifest({
      entryPath: header.entryPath,
      files: parsedFiles.map((file) => ({
        mediaType: file.mediaType,
        path: file.path,
        sha256: file.sha256,
        size: file.size,
      })),
      routingMode: header.routingMode,
    });
    if (manifest.digest !== header.manifestDigest) {
      throw new Error(
        `Staged upload ${header.id} has an invalid persisted manifest digest.`,
      );
    }
    const manifestByPath = new Map(
      manifest.entries.map((entry) => [entry.path, entry] as const),
    );
    const files: readonly StagedUploadFile[] = parsedFiles.map((file) => {
      const entry = manifestByPath.get(file.path);
      if (entry === undefined || entry.disposition !== file.disposition) {
        throw new Error(
          `Staged upload ${header.id} has invalid persisted file metadata.`,
        );
      }
      return {
        entry,
        installedAt: file.installedAt,
        storageToken: file.storageToken,
        uploadedAt: file.uploadedAt,
      };
    });
    const commonUpload = {
      createdAt: header.createdAt,
      expiresAt: header.expiresAt,
      files,
      id: header.id,
      idempotencyKey: header.idempotencyKey,
      manifest,
      preparedAt: header.preparedAt,
      preparationAttempts: header.preparationAttempts,
      preparationLeaseExpiresAt: header.preparationLeaseExpiresAt,
      preparationState: header.preparationState,
      principalId: header.principalId,
      projectId: header.projectId,
    };
    if (header.status === uploadStatuses.open) {
      return {
        ...commonUpload,
        committedVersionId: header.committedVersionId,
        status: header.status,
      };
    }
    return {
      ...commonUpload,
      committedVersionId: header.committedVersionId,
      status: header.status,
    };
  }

  #readPublishedVersion(
    projectId: string,
    versionId: string,
    replayed: boolean,
  ): PublishedVersion {
    const row = this.#database
      .prepare(
        `SELECT
          a.id AS artifactId,
          a.project_id AS projectId,
          a.name AS artifactName,
          a.access_setting AS accessSetting,
          a.current_version_id AS currentVersionId,
          a.created_at AS artifactCreatedAt,
          a.deleted_at AS artifactDeletedAt,
          v.id AS versionId,
          v.number AS versionNumber,
          v.manifest_digest AS manifestDigest,
          v.entry_path AS entryPath,
          v.routing_mode AS routingMode,
          v.content_token AS contentToken,
          v.publisher_principal_id AS publisherPrincipalId,
          v.created_at AS versionCreatedAt,
          v.state AS versionState,
          v.base_version_id AS baseVersionId
        FROM versions v
        JOIN artifacts a ON a.id = v.artifact_id
        WHERE v.project_id = ? AND v.id = ? AND a.deleted_at IS NULL`,
      )
      .get(projectId, versionId);
    const parsed = publishedRowSchema.parse(row);
    const artifact: ArtifactRecord = {
      accessSetting: parsed.accessSetting,
      createdAt: parsed.artifactCreatedAt,
      currentVersionId: parsed.currentVersionId,
      deletedAt: parsed.artifactDeletedAt,
      id: parsed.artifactId,
      name: parsed.artifactName,
      projectId: parsed.projectId,
      tags: this.#readTags(parsed.artifactId),
    };
    const version: VersionRecord = {
      artifactId: parsed.artifactId,
      baseVersionId: parsed.baseVersionId,
      contentToken: parsed.contentToken,
      createdAt: parsed.versionCreatedAt,
      entryPath: parsed.entryPath,
      id: parsed.versionId,
      manifestDigest: parsed.manifestDigest,
      number: parsed.versionNumber,
      publisherPrincipalId: parsed.publisherPrincipalId,
      projectId: parsed.projectId,
      routingMode: parsed.routingMode,
      state: parsed.versionState,
    };
    return {artifact, replayed, version};
  }

  #readPublishedVersionById(
    versionId: string,
    replayed: boolean,
  ): PublishedVersion {
    const row = this.#database.prepare(
      "SELECT project_id AS projectId FROM versions WHERE id = ?",
    ).get(versionId);
    const {projectId} = z.object({projectId: z.string()}).parse(row);
    return this.#readPublishedVersion(projectId, versionId, replayed);
  }

  #readProject(projectId: string): ProjectRecord {
    const project = this.#readProjectOrNull(projectId);
    if (project === null) {
      throw new ProjectNotFound({message: "The project does not exist."});
    }
    return project;
  }

  #readProjectOrNull(projectId: string): ProjectRecord | null {
    const row = this.#database.prepare(`
      SELECT id, installation_id AS installationId, name,
        created_at AS createdAt, archived_at AS archivedAt
      FROM projects
      WHERE id = ?
    `).get(projectId);
    return projectRowSchema.nullable().parse(row ?? null);
  }

  #completeGitHistoryRepositoryRemoval(
    artifactId: string,
    completedAt: string,
  ): void {
    this.#database.prepare(`
      UPDATE git_history_repositories SET status = 'deleted', updated_at = ?
      WHERE installation_id = ? AND artifact_id = ?
    `).run(completedAt, this.#installationId, artifactId);
    this.#database.prepare(`
      UPDATE git_history_mappings SET status = 'deleted'
      WHERE installation_id = ? AND artifact_id = ?
    `).run(this.#installationId, artifactId);
    this.#database.prepare(`
      UPDATE git_history_budget_reservations SET state = 'released', updated_at = ?
      WHERE installation_id = ? AND job_id IN (
        SELECT id FROM git_history_jobs
        WHERE installation_id = ? AND artifact_id = ?
      )
    `).run(
      completedAt,
      this.#installationId,
      this.#installationId,
      artifactId,
    );
    this.#database.prepare(`
      UPDATE git_history_jobs SET state = 'done', lease_expires_at = NULL,
        last_error = NULL, updated_at = ?
      WHERE installation_id = ? AND artifact_id = ?
    `).run(completedAt, this.#installationId, artifactId);
  }

  #assertGitHistoryClaim(job: GitHistoryJob, now: string): void {
    const current = this.#database.prepare(`
      SELECT 1 FROM git_history_jobs
      WHERE installation_id = ? AND id = ? AND state = 'claimed'
        AND attempts = ? AND lease_expires_at > ?
    `).get(this.#installationId, job.id, job.attempts, now);
    if (current === undefined) throw new GitHistoryLeaseLost();
  }

  #transaction<Result>(operation: () => Result): Result {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const result = operation();
      this.#database.exec("COMMIT;");
      return result;
    } catch (error) {
      this.#database.exec("ROLLBACK;");
      throw error;
    }
  }
}

const commentThreadColumns = `SELECT
    t.id AS id,
    t.installation_id AS installationId,
    t.project_id AS projectId,
    t.artifact_id AS artifactId,
    t.version_id AS versionId,
    t.path AS path,
    t.anchor_json AS anchorJson,
    t.body AS body,
    t.state AS state,
    t.author_principal_id AS authorPrincipalId,
    t.author_principal_kind AS authorPrincipalKind,
    t.author_display_name AS authorDisplayName,
    t.author_authorized_by_principal_id AS authorAuthorizedByPrincipalId,
    t.resolved_at AS resolvedAt,
    t.resolved_by_principal_id AS resolvedByPrincipalId,
    t.resolved_by_principal_kind AS resolvedByPrincipalKind,
    t.resolved_by_display_name AS resolvedByDisplayName,
    t.resolved_by_authorized_by_principal_id AS resolvedByAuthorizedByPrincipalId,
    t.created_at AS createdAt,
    t.updated_at AS updatedAt,
    (SELECT COUNT(*) FROM comment_replies r WHERE r.thread_id = t.id) AS replyCount
  FROM comment_threads t`;

const registeredAgentColumns = `SELECT
    id AS id,
    installation_id AS installationId,
    connection_key AS connectionKey,
    display_name AS displayName,
    kind AS kind,
    working_directory AS workingDirectory,
    agent_session_id AS agentSessionId,
    principal_id AS principalId,
    created_at AS createdAt,
    last_seen_at AS lastSeenAt,
    capabilities_json AS capabilitiesJson,
    activity_state AS activityState,
    activity_at AS activityAt
  FROM registered_agents`;

const agentDispatchColumns = `SELECT
    d.id AS id,
    d.installation_id AS installationId,
    d.project_id AS projectId,
    d.agent_id AS agentId,
    d.agent_display_name AS agentDisplayName,
    d.thread_ids_json AS threadIdsJson,
    d.note AS note,
    d.state AS state,
    d.sender_principal_id AS senderPrincipalId,
    d.sender_principal_kind AS senderPrincipalKind,
    d.sender_display_name AS senderDisplayName,
    d.sender_authorized_by_principal_id AS senderAuthorizedByPrincipalId,
    d.idempotency_key AS idempotencyKey,
    d.claimed_at AS claimedAt,
    d.lease_expires_at AS leaseExpiresAt,
    d.delivered_at AS deliveredAt,
    d.addressed_at AS addressedAt,
    d.failed_at AS failedAt,
    d.failure_reason AS failureReason,
    d.canceled_at AS canceledAt,
    d.created_at AS createdAt,
    d.updated_at AS updatedAt
  FROM agent_dispatches d`;

const commentReplyColumns = `SELECT
    r.id AS id,
    r.thread_id AS threadId,
    r.project_id AS projectId,
    r.body AS body,
    r.author_principal_id AS authorPrincipalId,
    r.author_principal_kind AS authorPrincipalKind,
    r.author_display_name AS authorDisplayName,
    r.author_authorized_by_principal_id AS authorAuthorizedByPrincipalId,
    r.created_at AS createdAt,
    r.updated_at AS updatedAt
  FROM comment_replies r`;

function serializeCommentAnchor(carrier: {readonly anchor: unknown}): string | null {
  return carrier.anchor === null || carrier.anchor === undefined
    ? null
    : JSON.stringify(carrier.anchor);
}

// A comment action never carries the caller's idempotency key: that key already
// belongs to a publish, a restore, or another comment write in the same project.
// Derived keys must also stay unique when two mutations on one thread land in
// the same millisecond, so the key carries the action row id rather than the
// changed-at timestamp.
const sqliteActionTriggerStatements = [
  `CREATE TRIGGER IF NOT EXISTS actions_project_insert
   BEFORE INSERT ON actions
   WHEN NEW.artifact_id IS NOT NULL AND (
     NOT EXISTS (
       SELECT 1 FROM artifacts
       WHERE id = NEW.artifact_id AND project_id = NEW.project_id
     ) OR NOT EXISTS (
       SELECT 1 FROM versions
       WHERE id = NEW.version_id AND project_id = NEW.project_id
     )
   )
   BEGIN
     SELECT RAISE(ABORT, 'action project mismatch');
   END`,
  `CREATE TRIGGER IF NOT EXISTS actions_project_update
   BEFORE UPDATE OF project_id ON actions
   WHEN NEW.project_id IS NOT OLD.project_id
   BEGIN
     SELECT RAISE(ABORT, 'action project cannot change');
   END`,
] as const;

function commentActionIdentity(threadId: string) {
  const actionId = crypto.randomUUID();
  return {actionId, idempotencyKey: `comment:${threadId}:${actionId}`};
}

function commentUpdateActionKind(
  command: UpdateCommentThread,
): ArtifactActionRecord["action"] {
  if (command.state === null) return artifactActionKinds.commentUpdate;
  return command.state.state === commentThreadStates.resolved
    ? artifactActionKinds.commentResolve
    : artifactActionKinds.commentReopen;
}

function commentAuthorFromRow(
  row: z.infer<typeof commentThreadRowSchema> | z.infer<typeof commentReplyRowSchema>,
): CommentAuthor {
  return {
    authorizedByPrincipalId: row.authorAuthorizedByPrincipalId,
    displayName: row.authorDisplayName,
    principalId: row.authorPrincipalId,
    principalKind: principalKindFromStorage(row.authorPrincipalId, row.authorPrincipalKind),
  };
}

function commentThreadFromRow(
  row: z.infer<typeof commentThreadRowSchema>,
): CommentThreadRecord {
  return {
    anchor: row.anchorJson === null ? null : JSON.parse(row.anchorJson),
    artifactId: row.artifactId,
    author: commentAuthorFromRow(row),
    body: row.body,
    createdAt: row.createdAt,
    id: row.id,
    installationId: row.installationId,
    path: row.path,
    projectId: row.projectId,
    replyCount: row.replyCount,
    resolvedAt: row.resolvedAt,
    resolvedBy: row.resolvedByPrincipalId === null ||
        row.resolvedByPrincipalKind === null ||
        row.resolvedByDisplayName === null
      ? null
      : {
        authorizedByPrincipalId: row.resolvedByAuthorizedByPrincipalId,
        displayName: row.resolvedByDisplayName,
        principalId: row.resolvedByPrincipalId,
        principalKind: principalKindFromStorage(row.resolvedByPrincipalId, row.resolvedByPrincipalKind),
      },
    state: row.state,
    updatedAt: row.updatedAt,
    versionId: row.versionId,
  };
}

function commentReplyFromRow(
  row: z.infer<typeof commentReplyRowSchema>,
): CommentReplyRecord {
  return {
    author: commentAuthorFromRow(row),
    body: row.body,
    createdAt: row.createdAt,
    id: row.id,
    projectId: row.projectId,
    threadId: row.threadId,
    updatedAt: row.updatedAt,
  };
}

function missingComment(): CommentNotFound {
  return new CommentNotFound({
    message: "The comment thread or reply does not exist.",
  });
}

function missingSourceBinding(): ArtifactNotFound {
  return new ArtifactNotFound({
    message: "The artifact does not have a source binding.",
  });
}

function missingDispatch(): AgentDispatchNotFound {
  return new AgentDispatchNotFound({message: "The dispatch does not exist."});
}

function dispatchedCommentDeletionConflict(): DispatchStateConflict {
  return new DispatchStateConflict({
    message:
      "This comment has been sent to an agent and cannot be deleted until the dispatch is complete.",
  });
}

function agentDispatchFromRow(
  row: z.infer<typeof agentDispatchRowSchema>,
): AgentDispatchRecord {
  return {
    addressedAt: row.addressedAt,
    agentDisplayName: row.agentDisplayName,
    agentId: row.agentId,
    canceledAt: row.canceledAt,
    claimedAt: row.claimedAt,
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
    failedAt: row.failedAt,
    failureReason: row.failureReason,
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    installationId: row.installationId,
    leaseExpiresAt: row.leaseExpiresAt,
    note: row.note,
    projectId: row.projectId,
    sender: {
      authorizedByPrincipalId: row.senderAuthorizedByPrincipalId,
      displayName: row.senderDisplayName,
      principalId: row.senderPrincipalId,
      principalKind: row.senderPrincipalKind,
    },
    state: row.state,
    threadIds: threadIdsSchema.parse(JSON.parse(row.threadIdsJson)),
    updatedAt: row.updatedAt,
  };
}

// Stored timestamps are canonical millisecond ISO text, so offsets computed
// through Date round-trip into the same lexicographically comparable format.
function isoAfter(instant: string, milliseconds: number): string {
  return new Date(Date.parse(instant) + milliseconds).toISOString();
}

function isoBefore(instant: string, milliseconds: number): string {
  return new Date(Date.parse(instant) - milliseconds).toISOString();
}

function isSqliteConstraint(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes("constraint failed");
}

function candidateStale(number: number): CandidateStale {
  return new CandidateStale({
    message: `Current moved past the base of candidate version ${number}; stage a new candidate on the current version.`,
  });
}

function candidateNotOpen(version: VersionRecord): CandidateNotOpen {
  return new CandidateNotOpen({
    message: `Version ${version.number} is ${version.state}, not an open candidate.`,
  });
}

function versionNotRestorable(): VersionNotRestorable {
  return new VersionNotRestorable({
    message: "Only accepted versions can be restored; promote a candidate instead.",
  });
}

function changedDuringManagement(): ArtifactMutationConflict {
  return new ArtifactMutationConflict({
    message: "The artifact changed during the management operation.",
  });
}

function pageFromRows<Item extends PageCursor>(
  rows: readonly Item[],
  limit: number,
  rankOf: ((item: Item) => number) | null = null,
): PageResult<Item> {
  const items = rows.slice(0, limit);
  const lastItem = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && lastItem !== undefined
      ? rankOf === null
        ? {createdAt: lastItem.createdAt, id: lastItem.id}
        : {createdAt: lastItem.createdAt, id: lastItem.id, rank: rankOf(lastItem)}
      : null,
  };
}

/**
 * The project-scope indexes and guard triggers. A table rebuild drops the
 * triggers that name the rebuilt table, so every rebuild re-installs this set
 * inside its own transaction; the project-scope migration installs it too.
 */
const projectScopeGuardsSql = `
  DROP INDEX IF EXISTS versions_artifact_id;
  DROP INDEX IF EXISTS artifacts_active_created;
  DROP INDEX IF EXISTS actions_artifact_created;
  DROP INDEX IF EXISTS staged_uploads_expiry;

  CREATE INDEX versions_artifact_id
    ON versions (project_id, artifact_id, number);
  CREATE INDEX artifacts_active_created
    ON artifacts (project_id, deleted_at, created_at DESC, id DESC);
  CREATE INDEX actions_artifact_created
    ON actions (project_id, artifact_id, created_at DESC, id DESC);
  CREATE INDEX staged_uploads_expiry
    ON staged_uploads (project_id, status, expires_at);

  CREATE TRIGGER IF NOT EXISTS artifacts_project_insert
  BEFORE INSERT ON artifacts
  WHEN NOT EXISTS (
    SELECT 1 FROM projects WHERE id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'artifact project not found');
  END;

  CREATE TRIGGER IF NOT EXISTS artifacts_project_update
  BEFORE UPDATE OF project_id ON artifacts
  WHEN NEW.project_id <> OLD.project_id
  BEGIN
    SELECT RAISE(ABORT, 'artifact project cannot change');
  END;

  CREATE TRIGGER IF NOT EXISTS artifacts_current_version_update
  BEFORE UPDATE OF current_version_id ON artifacts
  WHEN NEW.current_version_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM versions
    WHERE id = NEW.current_version_id
      AND artifact_id = NEW.id
      AND project_id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'artifact current version project mismatch');
  END;

  CREATE TRIGGER IF NOT EXISTS staged_uploads_project_insert
  BEFORE INSERT ON staged_uploads
  WHEN NOT EXISTS (
    SELECT 1 FROM projects WHERE id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'staged upload project not found');
  END;

  CREATE TRIGGER IF NOT EXISTS staged_uploads_project_update
  BEFORE UPDATE OF project_id ON staged_uploads
  WHEN NEW.project_id <> OLD.project_id
  BEGIN
    SELECT RAISE(ABORT, 'staged upload project cannot change');
  END;

  CREATE TRIGGER IF NOT EXISTS versions_project_insert
  BEFORE INSERT ON versions
  WHEN NOT EXISTS (
    SELECT 1 FROM artifacts
    WHERE id = NEW.artifact_id AND project_id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'version project mismatch');
  END;

  CREATE TRIGGER IF NOT EXISTS versions_project_update
  BEFORE UPDATE OF project_id ON versions
  WHEN NEW.project_id <> OLD.project_id
  BEGIN
    SELECT RAISE(ABORT, 'version project cannot change');
  END;

  CREATE TRIGGER IF NOT EXISTS actions_project_insert
  BEFORE INSERT ON actions
  WHEN NOT EXISTS (
    SELECT 1 FROM artifacts
    WHERE id = NEW.artifact_id AND project_id = NEW.project_id
  ) OR NOT EXISTS (
    SELECT 1 FROM versions
    WHERE id = NEW.version_id AND project_id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'action project mismatch');
  END;

  CREATE TRIGGER IF NOT EXISTS actions_project_update
  BEFORE UPDATE OF project_id ON actions
  WHEN NEW.project_id <> OLD.project_id
  BEGIN
    SELECT RAISE(ABORT, 'action project cannot change');
  END;

  CREATE TRIGGER IF NOT EXISTS idempotency_project_insert
  BEFORE INSERT ON idempotency_records
  WHEN NOT EXISTS (
    SELECT 1 FROM artifacts
    WHERE id = NEW.artifact_id AND project_id = NEW.project_id
  ) OR NOT EXISTS (
    SELECT 1 FROM versions
    WHERE id = NEW.version_id AND project_id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'idempotency project mismatch');
  END;

  CREATE TRIGGER IF NOT EXISTS idempotency_project_update
  BEFORE UPDATE OF project_id ON idempotency_records
  WHEN NEW.project_id <> OLD.project_id
  BEGIN
    SELECT RAISE(ABORT, 'idempotency project cannot change');
  END;

  CREATE TRIGGER IF NOT EXISTS content_bootstrap_project_insert
  BEFORE INSERT ON content_bootstraps
  WHEN NOT EXISTS (
    SELECT 1 FROM artifacts
    WHERE id = NEW.artifact_id AND project_id = NEW.project_id
  ) OR NOT EXISTS (
    SELECT 1 FROM versions
    WHERE id = NEW.version_id AND project_id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'content bootstrap project mismatch');
  END;

  CREATE TRIGGER IF NOT EXISTS content_bootstrap_project_update
  BEFORE UPDATE OF project_id ON content_bootstraps
  WHEN NEW.project_id <> OLD.project_id
  BEGIN
    SELECT RAISE(ABORT, 'content bootstrap project cannot change');
  END;

  CREATE TRIGGER IF NOT EXISTS content_session_project_insert
  BEFORE INSERT ON content_sessions
  WHEN NOT EXISTS (
    SELECT 1 FROM artifacts
    WHERE id = NEW.artifact_id AND project_id = NEW.project_id
  ) OR NOT EXISTS (
    SELECT 1 FROM versions
    WHERE id = NEW.version_id AND project_id = NEW.project_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'content session project mismatch');
  END;

  CREATE TRIGGER IF NOT EXISTS content_session_project_update
  BEFORE UPDATE OF project_id ON content_sessions
  WHEN NEW.project_id <> OLD.project_id
  BEGIN
    SELECT RAISE(ABORT, 'content session project cannot change');
  END;
`;
