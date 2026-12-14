import {ReviewSetService} from "../application/review-sets.js";
import type {ReviewSetStore} from "../core/review-sets.js";
import type {AccessRepository} from "../core/access-ports.js";
import type {ShareLinkRepository} from "../core/share-link-ports.js";
import {createHash, randomUUID, timingSafeEqual} from "node:crypto";

import { DateTime, Effect, Layer, Redacted } from "effect";

import {
  AuthenticationService,
  type BearerCredentialVerifier,
  type ExternalMcpBearerVerifier,
} from "../application/authentication.js";
import {
  digestIdentitySecret,
  type IdentitySecretProvider,
  InstallationAccessService,
} from "../application/installation-access.js";
import {
  type InteractiveIdentityProvider,
  InteractiveLoginService,
} from "../application/interactive-login.js";
import {ActivityService} from "../application/activity.js";
import {
  makePrincipalActivity,
  PrincipalActivityService,
} from "../application/principal-activity.js";
import {
  type AgentDispatchDependencies,
  type AgentDispatchRepositoryFailure,
  AgentDispatchService,
} from "../application/agent-dispatch.js";
import {
  type ArtifactCommentDependencies,
  ArtifactCommentService,
  type CommentRepositoryFailure,
} from "../application/artifact-comments.js";
import {
  type ArtifactManagementDependencies,
  ArtifactManagementService,
  type CandidateRepositoryFailure,
} from "../application/artifact-management.js";
import { type AccessRepositoryEffects, AuthorizationService } from "../application/authorization.js";
import {
  type CompareArtifactDependencies,
  CompareArtifactService,
} from "../application/compare-artifact.js";
import {
  type ContentAccessDependencies,
  ContentAccessService,
} from "../application/content-access.js";
import {ExpiredStagingCleanupService, type ExpiredStagingCleanupDependencies} from
  "../application/expired-staging-cleanup.js";
import {
  type GitHistoryAccessDependencies,
  GitHistoryAccessService,
} from "../application/git-history-access.js";

import {
  disabledLinkedArtifactLayer,
  type LinkedArtifactConfiguration,
  type LinkedSourceEngineOperations,
  LinkedArtifactService,
} from "../application/linked-artifacts.js";
import {
  type PublishArtifactDependencies,
  PublishArtifactService,
  type PublishBlobStorage,
} from "../application/publish-artifact.js";
import {
  type StagedUploadDependencies,
  StagedUploadService,
  type StagingStoragePort,
} from "../application/staged-upload.js";
import {
  PublicationPreparationService,
  type PublicationPreparationConfig,
  type PublicationPreparationDependencies,
} from "../application/publication-preparation.js";
import {maximumDeclaredFiles} from "../core/publishing-limits.js";
import {
  type ProjectManagementDependencies,
  ProjectManagementService,
} from "../application/project-management.js";
import {
  type ProjectGitHistoryDependencies,
  type ProjectGitHistoryStore,
  ProjectGitHistoryService,
} from "../application/project-git-history.js";
import {
  type ListPublicLinks,
  type PublicLinkAdministrationRepository,
  PublicLinkAdministrationService,
  type PublicLinkInventoryPage,
} from "../application/public-link-administration.js";
import {
  AgentDispatchNotFound,
  AgentNotFound,
  ArtifactNotFound,
  ArtifactMutationConflict,
  ArtifactRepositoryFailure,
  AuthenticationRequired,
  BlobStorageFailure,
  CommentNotFound,
  CommentResolved,
  DispatchStateConflict,
  IdempotencyConflict,
  IdentityConflict,
  IdentityNotFound,
  IdentityRepositoryFailure,
  InvalidComment,
  InvalidDispatch,
  PublishConflict,
  CandidateNotOpen,
  CandidateStale,
  ProjectConflict,
  ProjectArchived,
  ProjectNotFound,
  LoginAttemptRejected,
  StagingStorageFailure,
  UploadClosed,
  UploadExpired,
  UploadFileNotFound,
  UploadIncomplete,
  UploadNotFound,
  UploadedFileMismatch,
  VersionNotFound,
  VersionNotRestorable,
} from "../core/errors.js";
import {
  membershipRoles,
  principalCapabilities,
  principalKinds,
  type Principal,
} from "../core/identity.js";
import type {
  ActivityLog,
  AgentDispatchRepository,
  ArtifactRepository,
  BlobStore,
  Clock,
  CommentRepository,
  ContentSessionRepository,
  IdGenerator,
  ProjectRepository,
  SealedStagedSource,
  SourceBindingRepository,
  StagedUploadRepository,
  StagingStore,
} from "../core/ports.js";
import type {PublishedContentObserver} from "../core/content-variants.js";
import type {IdentityRepository} from "../core/identity-ports.js";
import type { ManifestEntry } from "../core/model.js";
import {randomBase64Url} from "../core/random.js";
import {redactedFailureCause} from "../observability/failure-cause-summary.js";
import {AccessAdministrationService} from "../application/access-administration.js";
import {resolveActiveGuest} from "../application/guest-links.js";
import {GuestReviewService} from "../application/guest-review.js";
import {ShareLinkService, type ShareLinkRepositoryEffects} from "../application/share-links.js";
import {InvitationService} from "../application/invitations.js";
import { FileVerificationError } from "../storage/verified-file.js";
import {defaultStagingCleanupPolicy} from
  "../lifecycle/staging-cleanup.js";
import {
  disabledGitHistoryCapability,
  fixedGitHistoryCapabilityReader,
  type GitHistoryCapabilityReader,
} from "../git-history/git-history-capability.js";
import type {
  GitHistoryMirrorStore,
  GitHistoryProvider,
} from "../git-history/git-history-mirror.js";
import {LibraryCatalogService} from "../application/library-catalog.js";
import type {LibraryDatesStore} from "../core/library.js";

/** Concrete Node adapters reused by the Effect application layer. */
export interface ApplicationAdapters {
  /** Installation policy, project access settings, member grants, and share links (ADR 0033). */
  readonly access: AccessRepository & ShareLinkRepository;
  readonly apiToken: Redacted.Redacted | null;
  readonly autoAdmitEmailDomains?: ReadonlyArray<string> | undefined;
  readonly blobs: BlobStore;
  readonly bootstrapAdministratorEmail: string;
  readonly clock: Clock;
  readonly externalApiBearerVerifier: BearerCredentialVerifier | null;
  readonly externalMcpBearerVerifier: BearerCredentialVerifier | null;
  readonly externalMcpOAuthVerifier: ExternalMcpBearerVerifier | null;
  /**
   * Agent-dispatch persistence. Every backend implements the dispatch tables,
   * so omitting the slot is a compile error rather than a runtime failure.
   */
  readonly dispatches: AgentDispatchRepository;
  readonly ids: IdGenerator;
  readonly identityRepository: IdentityRepository;
  readonly installationId: string;
  readonly interactiveIdentityProvider: InteractiveIdentityProvider | null;
  /** Live optional-provider state used to guard project enablement. */
  readonly gitHistory?: GitHistoryCapabilityReader;
  /** Optional managed provider used only after application authorization. */
  readonly gitHistoryProvider?: GitHistoryProvider;
  /**
   * Linked-artifact adapters, present only on a local deployment that has
   * enabled the capability. Absent, every runtime still provides the
   * linked-artifact service through its disabled layer, which answers the
   * stable capability-unavailable shape.
   */
  readonly linked?: LinkedApplicationAdapters;
  readonly localBootstrapCredential: Redacted.Redacted | null;
  readonly protectBootstrapAdministrator: boolean;
  readonly repository: ActivityLog & ArtifactRepository &
    CommentRepository &
    ContentSessionRepository &
    ProjectRepository &
    ProjectGitHistoryStore &
    GitHistoryMirrorStore &
    LibraryDatesStore & ReviewSetStore &
    PublicLinkInventoryStore &
    StagedUploadRepository;
  readonly staging: StagingStore;
  readonly stagingCleanupPolicy?: {
    readonly concurrency: number;
    readonly settleDelayMilliseconds: number;
  };
  /**
   * Sizes each publication-preparation pass. Defaults to installing all declared
   * files in one pass, preserving single-request behavior on Node runtimes.
   */
  readonly publicationPreparationConfig?: PublicationPreparationConfig;
  /** Notified after a commit creates a version, for example to queue content variants. */
  readonly publishedContent?: PublishedContentObserver;
}

/** Node-only linked-artifact adapters supplied by the local deployment. */
export interface LinkedApplicationAdapters {
  readonly bindings: SourceBindingRepository;
  readonly configuration: LinkedArtifactConfiguration;
  readonly engine: LinkedSourceEngineOperations;
}

interface PublicLinkInventoryStore {
  readonly listPublicLinks: (
    command: ListPublicLinks,
  ) => Promise<PublicLinkInventoryPage>;
}

/** Build Node application services over the selected persistence adapters. */
export function createApplicationLayer(
  adapters: ApplicationAdapters,
): Layer.Layer<
  | AccessAdministrationService
  | ShareLinkService
  | GuestReviewService
  | ActivityService
  | AgentDispatchService
  | AuthenticationService
  | ArtifactCommentService
  | ArtifactManagementService
  | AuthorizationService
  | CompareArtifactService
  | ContentAccessService
  | ExpiredStagingCleanupService
  | GitHistoryAccessService
  | InstallationAccessService
  | InteractiveLoginService
  | InvitationService
  | LibraryCatalogService
  | ReviewSetService
  | PrincipalActivityService
  | LinkedArtifactService
  | PublishArtifactService
  | ProjectGitHistoryService
  | ProjectManagementService
  | PublicLinkAdministrationService
  | PublicationPreparationService
  | StagedUploadService
> {
  const clock = {
    now: Effect.sync(() => DateTime.makeUnsafe(adapters.clock.now())),
  };
  const publishBlobs: PublishBlobStorage = {
    put: (write) =>
      Effect.tryPromise({
        try: (fiberSignal) => adapters.blobs.put({
          ...write,
          signal: combineAbortSignals(fiberSignal, write.signal),
        }),
        catch: (cause) =>
          new BlobStorageFailure({cause: redactedFailureCause(cause), operation: "put"}),
      }),
  };
  if (adapters.blobs.promote !== undefined) {
    const promote = adapters.blobs.promote.bind(adapters.blobs);
    publishBlobs.promote = (source: SealedStagedSource) =>
      Effect.tryPromise({
        try: () => promote(source),
        catch: (cause) =>
          new BlobStorageFailure({cause: redactedFailureCause(cause), operation: "promote"}),
      });
  }
  const publishDependencies: PublishArtifactDependencies = {
    blobs: publishBlobs,
    clock,
    ids: adapters.ids,
    repository: {
      assertPublicationSourceReady: (source, manifestDigest, commitTime) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.assertPublicationSourceReady(
              source,
              manifestDigest,
              commitTime,
            ),
          catch: classifySourceReadinessFailure,
        }),
      commitNewArtifact: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.commitNewArtifact(command),
          catch: classifyCommitNewFailure,
        }),
      commitVersion: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.commitVersion(command),
          catch: classifyCommitVersionFailure,
        }),
      findIdempotentPublication: (projectId, idempotencyKey, inputDigest) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findIdempotentPublication(
              projectId,
              idempotencyKey,
              inputDigest,
            ),
          catch: (cause) =>
            cause instanceof IdempotencyConflict
              ? cause
              : repositoryFailure("findIdempotentPublication", cause),
        }),
      findPublicationByIdempotencyKey: (projectId, principalId, idempotencyKey) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findPublicationByIdempotencyKey(
              projectId,
              principalId,
              idempotencyKey,
            ),
          catch: (cause) => repositoryFailure("findPublicationByIdempotencyKey", cause),
        }),
      findCurrentVersion: (projectId, artifactId) =>
        Effect.tryPromise({
          try: () => adapters.repository.findCurrentVersion(projectId, artifactId),
          catch: (cause) => repositoryFailure("findCurrentVersion", cause),
        }),
    },
  };
  if (adapters.publishedContent !== undefined) {
    Object.assign(publishDependencies, {publishedContent: adapters.publishedContent});
  }
  const stagingPort: StagingStoragePort = {
    open: (uploadId, storageToken) =>
      Effect.tryPromise({
        try: () => adapters.staging.open(uploadId, storageToken),
        catch: (cause) =>
          new StagingStorageFailure({cause: redactedFailureCause(cause), operation: "open"}),
      }),
    put: (write) =>
      Effect.tryPromise({
        try: (fiberSignal) => adapters.staging.put({
          ...write,
          signal: combineAbortSignals(fiberSignal, write.signal),
        }),
        catch: (cause) =>
          cause instanceof FileVerificationError
            ? new UploadedFileMismatch({
              message:
                "The uploaded bytes do not match the declared size and SHA-256 fingerprint.",
            })
            : new StagingStorageFailure({cause: redactedFailureCause(cause), operation: "put"}),
      }),
    remove: (uploadId, storageToken) =>
      Effect.tryPromise({
        try: () => adapters.staging.remove(uploadId, storageToken),
        catch: (cause) =>
          new StagingStorageFailure({cause: redactedFailureCause(cause), operation: "remove"}),
      }),
  };
  const preparationDependencies: PublicationPreparationDependencies = {
    blobs: publishBlobs,
    clock,
    config: adapters.publicationPreparationConfig ?? {
      filesPerPass: maximumDeclaredFiles,
      preparedEntriesPerPass: maximumDeclaredFiles,
    },
    repository: {
      claimUploadPreparation: (uploadId, now, leaseExpiresAt) =>
        adapters.repository.claimUploadPreparation(uploadId, now, leaseExpiresAt),
      countPreparedManifestEntries: (uploadId) =>
        adapters.repository.countPreparedManifestEntries(uploadId),
      extendStagedUploadExpiry: (uploadId, attempts, newExpiresAt) =>
        adapters.repository.extendStagedUploadExpiry(uploadId, attempts, newExpiresAt),
      findStagedUpload: (projectId, uploadId, principalId) =>
        adapters.repository.findStagedUpload(projectId, uploadId, principalId),
      markUploadPrepared: (uploadId, attempts, preparedAt) =>
        adapters.repository.markUploadPrepared(uploadId, attempts, preparedAt),
      recordStagedFileInstalled: (uploadId, storageToken, attempts, installedAt) =>
        adapters.repository.recordStagedFileInstalled(
          uploadId,
          storageToken,
          attempts,
          installedAt,
        ),
      releaseUploadPreparation: (uploadId, attempts) =>
        adapters.repository.releaseUploadPreparation(uploadId, attempts),
      renewUploadPreparation: (uploadId, attempts, now, leaseExpiresAt) =>
        adapters.repository.renewUploadPreparation(
          uploadId,
          attempts,
          now,
          leaseExpiresAt,
        ),
      writePreparedManifestEntries: (uploadId, attempts, entries) =>
        adapters.repository.writePreparedManifestEntries(
          uploadId,
          attempts,
          entries,
        ),
    },
    staging: stagingPort,
  };
  const preparationLayer = PublicationPreparationService.layer(preparationDependencies);
  const cleanupRepository = expiredStagingCleanupRepository(adapters.repository);
  const stagedDependencies: StagedUploadDependencies = {
    reuse: {
      hasContent: (projectId, sha256, size) => Effect.tryPromise({
        try: () => adapters.repository.hasReusableContent(projectId, sha256, size),
        catch: (cause) => repositoryFailure("hasReusableContent", cause),
      }),
      open: (sha256) => Effect.tryPromise({
        try: () => adapters.blobs.open(sha256),
        catch: (cause) => new BlobStorageFailure({cause: redactedFailureCause(cause), operation: "open"}),
      }),
    },
    clock,
    ids: adapters.ids,
    staging: stagingPort,
    uploads: {
      createStagedUpload: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.createStagedUpload(command),
          catch: (cause) => cause instanceof ProjectArchived
            ? cause
            : repositoryFailure("createStagedUpload", cause),
        }),
      findStagedUpload: (projectId, uploadId, principalId) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findStagedUpload(
              projectId,
              uploadId,
              principalId,
            ),
          catch: (cause) => repositoryFailure("findStagedUpload", cause),
        }),
      findStagedUploadByIdempotencyKey: (projectId, principalId, idempotencyKey) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findStagedUploadByIdempotencyKey(
              projectId,
              principalId,
              idempotencyKey,
            ),
          catch: (cause) => repositoryFailure("findStagedUploadByIdempotencyKey", cause),
        }),
      findStagedUploadFileSlot: (
        projectId,
        uploadId,
        principalId,
        storageToken,
      ) => Effect.tryPromise({
        try: () => adapters.repository.findStagedUploadFileSlot(
          projectId,
          uploadId,
          principalId,
          storageToken,
        ),
        catch: (cause) => repositoryFailure("findStagedUploadFileSlot", cause),
      }),
      ...cleanupRepository,
      markStagedFileUploaded: (
        projectId,
        uploadId,
        principalId,
        storageToken,
        uploadedAt,
        installedAt,
      ) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.markStagedFileUploaded(
              projectId,
              uploadId,
              principalId,
              storageToken,
              uploadedAt,
              installedAt,
            ),
          catch: (cause) => {
            if (
              cause instanceof UploadNotFound ||
              cause instanceof UploadClosed ||
              cause instanceof UploadFileNotFound ||
              cause instanceof UploadExpired ||
              cause instanceof ProjectArchived
            ) {
              return cause;
            }
            return repositoryFailure("markStagedFileUploaded", cause);
          },
        }),
    },
  };
  const projectDependencies: ProjectManagementDependencies = {
    applyDefaultAccess: (projectId, attribution) => Effect.gen(function*() {
      const access = accessRepositoryEffects(adapters.access);
      const {policy} = yield* access.readAccessPolicy(adapters.installationId);
      if (policy.projects.defaultMode !== "restricted") return;
      yield* access.writeProjectAccess({
        accessMode: "restricted",
        attribution,
        defaultMemberRole: "editor",
        expectedRevision: 0,
        installationId: adapters.installationId,
        projectId,
      });
    }),
    clock,
    ids: adapters.ids,
    installationId: adapters.installationId,
    repository: {
      createProject: (command) => Effect.tryPromise({
        try: () => adapters.repository.createProject(command),
        catch: (cause) => cause instanceof ProjectConflict
          ? cause
          : repositoryFailure("createProject", cause),
      }),
      findProject: (projectId) => Effect.tryPromise({
        try: () => adapters.repository.findProject(projectId),
        catch: (cause) => repositoryFailure("findProject", cause),
      }),
      listProjects: () => Effect.tryPromise({
        try: () => adapters.repository.listProjects(),
        catch: (cause) => repositoryFailure("listProjects", cause),
      }),
      renameProject: (command) => Effect.tryPromise({
        try: () => adapters.repository.renameProject(command),
        catch: (cause) => cause instanceof ProjectNotFound
          ? cause
          : repositoryFailure("renameProject", cause),
      }),
      setProjectArchive: (command) => Effect.tryPromise({
        try: () => adapters.repository.setProjectArchive(command),
        catch: (cause) =>
          cause instanceof ProjectNotFound || cause instanceof ProjectConflict
            ? cause
            : repositoryFailure("setProjectArchive", cause),
      }),
    },
  };
  const projectGitHistoryDependencies: ProjectGitHistoryDependencies = {
    clock,
    provider: adapters.gitHistory ?? fixedGitHistoryCapabilityReader(
      disabledGitHistoryCapability(),
    ),
    repository: {
      estimateProjectGitHistory: (projectId, limits) => Effect.tryPromise({
        try: () => adapters.repository.estimateProjectGitHistory(projectId, limits),
        catch: (cause) => repositoryFailure("estimateProjectGitHistory", cause),
      }),
      readProjectGitHistorySetting: (projectId) => Effect.tryPromise({
        try: () => adapters.repository.readProjectGitHistorySetting(projectId),
        catch: (cause) => repositoryFailure("readProjectGitHistorySetting", cause),
      }),
      readProjectGitHistoryProgress: (projectId) => Effect.tryPromise({
        try: () => adapters.repository.readProjectGitHistoryProgress(projectId),
        catch: (cause) => repositoryFailure("readProjectGitHistoryProgress", cause),
      }),
      storeProjectGitHistorySetting: (setting) => Effect.tryPromise({
        try: () => adapters.repository.storeProjectGitHistorySetting(setting),
        catch: (cause) => repositoryFailure("storeProjectGitHistorySetting", cause),
      }),
    },
  };
  const gitHistoryAccessDependencies: GitHistoryAccessDependencies = {
    provider: adapters.gitHistoryProvider ?? null,
    repository: {
      findArtifact: (projectId, artifactId) => Effect.tryPromise({
        try: () => adapters.repository.findArtifact(projectId, artifactId),
        catch: (cause) => repositoryFailure("findArtifact", cause),
      }),
      findGitHistoryRepository: (projectId, artifactId) => Effect.tryPromise({
        try: () => adapters.repository.findGitHistoryRepository(projectId, artifactId),
        catch: (cause) => repositoryFailure("findGitHistoryRepository", cause),
      }),
      readProjectGitHistorySetting: (projectId) => Effect.tryPromise({
        try: () => adapters.repository.readProjectGitHistorySetting(projectId),
        catch: (cause) => repositoryFailure("readProjectGitHistorySetting", cause),
      }),
    },
  };
  const managementDependencies: ArtifactManagementDependencies = {
    clock,
    revokeShareLinks: (command) => shareLinkRepositoryEffects(adapters.access).revokeArtifactShareLinks({
      ...command,
      installationId: adapters.installationId,
    }),
    repository: {
      changeAccessSetting: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.changeAccessSetting(command),
          catch: classifyChangeAccessFailure,
        }),
      renameArtifact: (command) => Effect.tryPromise({
        try: () => adapters.repository.renameArtifact(command),
        catch: classifyRenameFailure,
      }),
      changeTags: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.changeTags(command),
          catch: classifyChangeTagsFailure,
        }),
      deleteArtifact: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.deleteArtifact(command),
          catch: classifyDeleteFailure,
        }),
      findArtifact: (projectId, artifactId) =>
        Effect.tryPromise({
          try: () => adapters.repository.findArtifact(projectId, artifactId),
          catch: (cause) => repositoryFailure("findArtifact", cause),
        }),
      findArtifactForAdministration: (projectId, artifactId) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findArtifactForAdministration(
              projectId,
              artifactId,
            ),
          catch: (cause) =>
            repositoryFailure("findArtifactForAdministration", cause),
        }),
      findVersionRecord: (projectId, artifactId, versionId) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findVersionRecord(
              projectId,
              artifactId,
              versionId,
            ),
          catch: (cause) => repositoryFailure("findVersionRecord", cause),
        }),
      findVersionMetadata: (projectId, artifactId, versionId) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findVersionMetadata(
              projectId,
              artifactId,
              versionId,
            ),
          catch: (cause) => repositoryFailure("findVersionMetadata", cause),
        }),
      listArtifactVersions: (projectId, artifactId, filter) =>
        Effect.tryPromise({
          try: () => adapters.repository.listArtifactVersions(projectId, artifactId, filter),
          catch: (cause) => repositoryFailure("listArtifactVersions", cause),
        }),
      listArtifactVersionsPage: (projectId, artifactId, cursor, limit, filter) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.listArtifactVersionsPage(
              projectId,
              artifactId,
              cursor,
              limit,
              filter,
            ),
          catch: (cause) => repositoryFailure("listArtifactVersionsPage", cause),
        }),
      listManifestEntriesPage: (projectId, artifactId, versionId, cursor, limit) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.listManifestEntriesPage(
              projectId,
              artifactId,
              versionId,
              cursor,
              limit,
            ),
          catch: (cause) => repositoryFailure("listManifestEntriesPage", cause),
        }),
      listArtifactActions: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.listArtifactActions(command),
          catch: (cause) => repositoryFailure("listArtifactActions", cause),
        }),
      listArtifacts: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.listArtifacts(command),
          catch: (cause) => repositoryFailure("listArtifacts", cause),
        }),
      restoreVersion: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.restoreVersion(command),
          catch: classifyRestoreFailure,
        }),
      promoteCandidate: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.promoteCandidate(command),
          catch: (cause) => classifyCandidateFailure("promoteCandidate", cause),
        }),
      closeCandidate: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.closeCandidate(command),
          catch: (cause) => classifyCandidateFailure("closeCandidate", cause),
        }),
    },
  };
  const commentDependencies: ArtifactCommentDependencies = {
    clock,
    ids: adapters.ids,
    installationId: adapters.installationId,
    repository: {
      clearThreads: (command) => commentEffect(
        "clearCommentThreads",
        () => adapters.repository.clearThreads(command),
      ),
      createReply: (command) => commentEffect(
        "createCommentReply",
        () => adapters.repository.createReply(command),
      ),
      createThread: (command) => commentEffect(
        "createCommentThread",
        () => adapters.repository.createThread(command),
      ),
      deleteReply: (command) => commentEffect(
        "deleteCommentReply",
        () => adapters.repository.deleteReply(command),
      ),
      deleteThread: (command) => commentEffect(
        "deleteCommentThread",
        () => adapters.repository.deleteThread(command),
      ),
      findArtifact: (projectId, artifactId) => commentEffect(
        "findArtifact",
        () => adapters.repository.findArtifact(projectId, artifactId),
      ),
      findVersionRecord: (projectId, artifactId, versionId) => commentEffect(
        "findVersionRecord",
        () => adapters.repository.findVersionRecord(
          projectId,
          artifactId,
          versionId,
        ),
      ),
      findThread: (projectId, artifactId, threadId) => commentEffect(
        "findCommentThread",
        () => adapters.repository.findThread(projectId, artifactId, threadId),
      ),
      listReplies: (threadId) => commentEffect(
        "listCommentReplies",
        () => adapters.repository.listReplies(threadId),
      ),
      listThreads: (command) => commentEffect(
        "listCommentThreads",
        () => adapters.repository.listThreads(command),
      ),
      commentRevision: (projectId, artifactId) => commentEffect(
        "readCommentRevision",
        () => adapters.repository.commentRevision(projectId, artifactId),
      ),
      updateReply: (command) => commentEffect(
        "updateCommentReply",
        () => adapters.repository.updateReply(command),
      ),
      updateThread: (command) => commentEffect(
        "updateCommentThread",
        () => adapters.repository.updateThread(command),
      ),
      versionContainsPath: (projectId, versionId, path) => commentEffect(
        "versionContainsPath",
        () => adapters.repository.versionContainsPath(projectId, versionId, path),
      ),
    },
  };
  const dispatchStore = adapters.dispatches;
  const dispatchDependencies: AgentDispatchDependencies = {
    clock,
    ids: adapters.ids,
    installationId: adapters.installationId,
    repository: {
      cancelDispatch: (command) => dispatchEffect(
        "cancelAgentDispatch",
        () => dispatchStore.cancelDispatch(command),
      ),
      claimNextDispatch: (agentId, now, bumpHeartbeat) => dispatchEffect(
        "claimAgentDispatch",
        () => dispatchStore.claimNextDispatch(agentId, now, bumpHeartbeat),
      ),
      createDispatch: (command) => dispatchEffect(
        "createAgentDispatch",
        () => dispatchStore.createDispatch(command),
      ),
      disconnectAgent: (installationId, agentId) => dispatchEffect(
        "disconnectRegisteredAgent",
        () => dispatchStore.disconnectAgent(installationId, agentId),
      ),
      findAgent: (installationId, agentId) => dispatchEffect(
        "findRegisteredAgent",
        () => dispatchStore.findAgent(installationId, agentId),
      ),
      findDispatch: (installationId, dispatchId, now) => dispatchEffect(
        "findAgentDispatch",
        () => dispatchStore.findDispatch(installationId, dispatchId, now),
      ),
      listAgents: (installationId, now) => dispatchEffect(
        "listRegisteredAgents",
        () => dispatchStore.listAgents(installationId, now),
      ),
      listDispatches: (command) => dispatchEffect(
        "listAgentDispatches",
        () => dispatchStore.listDispatches(command),
      ),
      markDelivered: (command) => dispatchEffect(
        "markAgentDispatchDelivered",
        () => dispatchStore.markDelivered(command),
      ),
      markFailed: (command) => dispatchEffect(
        "markAgentDispatchFailed",
        () => dispatchStore.markFailed(command),
      ),
      observeAddressed: (dispatchId, now) => dispatchEffect(
        "observeAgentDispatchAddressed",
        () => dispatchStore.observeAddressed(dispatchId, now),
      ),
      recordActivity: (command) => dispatchEffect(
        "recordAgentActivity",
        () => dispatchStore.recordActivity(command),
      ),
      registerAgent: (command) => dispatchEffect(
        "registerAgent",
        () => dispatchStore.registerAgent(command),
      ),
    },
  };
  const publicLinkAdministrationRepository: PublicLinkAdministrationRepository = {
    listPublicLinks: (command) =>
      Effect.tryPromise({
        try: () => adapters.repository.listPublicLinks(command),
        catch: (cause) => repositoryFailure("listPublicLinks", cause),
      }),
  };
  const comparisonDependencies: CompareArtifactDependencies = {
    blobs: {
      readBytes: (entry) =>
        Effect.tryPromise({
          try: () => readBlobBytes(adapters.blobs, entry),
          catch: (cause) =>
            new BlobStorageFailure({cause: redactedFailureCause(cause), operation: "open"}),
        }),
    },
    repository: {
      findArtifact: managementDependencies.repository.findArtifact,
      findVersionRecord: managementDependencies.repository.findVersionRecord,
    },
  };

  const guestValidity = {
    access: accessRepositoryEffects(adapters.access),
    clock,
    installationId: adapters.installationId,
    shareLinks: shareLinkRepositoryEffects(adapters.access),
  };
  const contentDependencies: ContentAccessDependencies = {
    clock,
    guestTarget: (guestId) => Effect.gen(function*() {
      const active = yield* resolveActiveGuest(guestValidity, guestId);
      if (active === null) return null;
      const {link} = active;
      if (link.target.kind === "pinned") {
        return {artifactId: link.artifactId, projectId: link.projectId, versionId: link.target.versionId};
      }
      const current = yield* Effect.tryPromise({
        try: () => adapters.repository.findCurrentVersion(link.projectId, link.artifactId),
        catch: (cause) => repositoryFailure("findCurrentVersion", cause),
      });
      return current === null
        ? null
        : {artifactId: link.artifactId, projectId: link.projectId, versionId: current.version.id};
    }),
    publicLinksEnabled: () => Effect.map(
      accessRepositoryEffects(adapters.access).readAccessPolicy(adapters.installationId),
      (stored) => stored.policy.shareLinks.enabled,
    ),
    repository: {
      createContentBootstrap: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.createContentBootstrap(command),
          catch: (cause) => repositoryFailure("createContentBootstrap", cause),
        }),
      exchangeContentBootstrap: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.exchangeContentBootstrap(command),
          catch: (cause) => repositoryFailure("exchangeContentBootstrap", cause),
        }),
      createPreviewLease: (command) =>
        Effect.tryPromise({
          try: () => adapters.repository.createPreviewLease(command),
          catch: (cause) => repositoryFailure("createPreviewLease", cause),
        }),
      findContentSession: (tokenDigest, contentToken, requestTime) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findContentSession(
              tokenDigest,
              contentToken,
              requestTime,
            ),
          catch: (cause) => repositoryFailure("findContentSession", cause),
        }),
      findPreviewLease: (tokenDigest, requestTime) =>
        Effect.tryPromise({
          try: () => adapters.repository.findPreviewLease(tokenDigest, requestTime),
          catch: (cause) => repositoryFailure("findPreviewLease", cause),
        }),
      findCurrentVersion: (projectId, artifactId) =>
        Effect.tryPromise({
          try: () => adapters.repository.findCurrentVersion(projectId, artifactId),
          catch: (cause) => repositoryFailure("findCurrentVersion", cause),
        }),
      findVersionRecord: (projectId, artifactId, versionId) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findVersionRecord(
              projectId,
              artifactId,
              versionId,
            ),
          catch: (cause) => repositoryFailure("findVersionRecord", cause),
        }),
      findVersionContent: (contentToken, requestedPath, fallback) =>
        Effect.tryPromise({
          try: () =>
            adapters.repository.findVersionContent(
              contentToken,
              requestedPath,
              fallback,
            ),
          catch: (cause) => repositoryFailure("findVersionContent", cause),
        }),
    },
    secrets: {
      digest: (token) =>
        createHash("sha256").update(Redacted.value(token)).digest("hex"),
      issue: () => {
        const raw = randomBase64Url(32);
        return {
          digest: createHash("sha256").update(raw).digest("hex"),
          token: Redacted.make(raw, {label: "content-session-token"}),
        };
      },
    },
  };

  const localPrincipal: Principal = {
    authorizedByPrincipalId: null,
    capabilities: [
      principalCapabilities.connectAgents,
      principalCapabilities.createArtifact,
      principalCapabilities.issueContentSession,
      principalCapabilities.manageAnyArtifact,
      principalCapabilities.manageProjects,
      principalCapabilities.publishAnyArtifact,
      principalCapabilities.readArtifacts,
      principalCapabilities.writeComments,
    ],
    displayName: "Local",
    id: "local-api-token",
    installationId: adapters.installationId,
    kind: principalKinds.service,
    membershipRole: membershipRoles.member,
    projectIds: [],
  };
  const identityRepository = adapters.identityRepository;
  const principalActivity = makePrincipalActivity({
    clock: adapters.clock,
    recorder: identityRepository,
  });
  const identitySecrets: IdentitySecretProvider = {
    digest: digestIdentitySecret,
    issue: () => randomBase64Url(32),
  };
  const identityLayer = InstallationAccessService.layer({
    findProject: (projectId) => Effect.tryPromise({
      try: () => adapters.repository.findProject(projectId),
      catch: (cause) => repositoryFailure("findProject", cause),
    }),
    autoAdmitEmailDomains: adapters.autoAdmitEmailDomains,
    contentAccessRevocation: {
      revokeForPrincipals: (principalIds) =>
        Effect.tryPromise({
          try: () => adapters.repository.revokeContentSessions(principalIds),
          catch: (cause) => repositoryFailure("revokeContentSessions", cause),
        }),
    },
    bootstrapAdministratorEmail: adapters.bootstrapAdministratorEmail,
    clock: adapters.clock,
    ids: {
      apiKeyId: () => `key_${randomUUID()}`,
      memberId: () => `member_${randomUUID()}`,
      sessionId: () => `session_${randomUUID()}`,
    },
    installationId: adapters.installationId,
    localBootstrapCredential: adapters.localBootstrapCredential,
    localLoginAttemptLifetimeMilliseconds: 60 * 1_000,
    principalActivity,
    protectBootstrapAdministrator: adapters.protectBootstrapAdministrator,
    repository: {
      admitMember: (command) => identityEffectWithConflict(
        "admitMember",
        () => identityRepository.admitMember(command),
      ),
      bindExternalIdentity: (command) => identityEffectWithConflict(
        "bindExternalIdentity",
        () => identityRepository.bindExternalIdentity(command),
      ),
      createApiKey: (key, attribution) => identityEffect(
        "createApiKey",
        () => identityRepository.createApiKey(key, attribution),
      ),
      createApplicationSession: (command) => identityEffect(
        "createApplicationSession",
        () => identityRepository.createApplicationSession(command),
      ),
      consumeLoginAttempt: (stateDigest, provider, consumedAt) =>
        loginAttemptEffect(
          "consumeLoginAttempt",
          () => identityRepository.consumeLoginAttempt(
            stateDigest,
            provider,
            consumedAt,
          ),
        ),
      createLoginAttempt: (attempt) => identityEffect(
        "createLoginAttempt",
        () => identityRepository.createLoginAttempt(attempt),
      ),
      findInvite: (installationId, inviteId) => identityEffect(
        "findInvite",
        () => identityRepository.findInvite(installationId, inviteId),
      ),
      redeemInvite: (record) => identityEffect(
        "redeemInvite",
        () => identityRepository.redeemInvite(record),
      ),
      deactivateMember: (installationId, memberId, updatedAt, attribution) =>
        identityEffectWithConflictOrNotFound(
          "deactivateMember",
          () => identityRepository.deactivateMember(
            installationId,
            memberId,
            updatedAt,
            attribution,
          ),
        ),
      reactivateMember: (installationId, memberId, updatedAt, attribution) =>
        identityEffectWithNotFound(
          "reactivateMember",
          () => identityRepository.reactivateMember(
            installationId,
            memberId,
            updatedAt,
            attribution,
          ),
        ),
      findActiveMemberByEmail: (installationId, email) => identityEffect(
        "findActiveMemberByEmail",
        () => identityRepository.findActiveMemberByEmail(installationId, email),
      ),
      findActiveMemberByExternalIdentity: (
        installationId,
        provider,
        subject,
      ) => identityEffect(
        "findActiveMemberByExternalIdentity",
        () => identityRepository.findActiveMemberByExternalIdentity(
          installationId,
          provider,
          subject,
        ),
      ),
      findMember: (installationId, memberId) => identityEffect(
        "findMember",
        () => identityRepository.findMember(installationId, memberId),
      ),
      findApiKey: (installationId, keyId) => identityEffect(
        "findApiKey",
        () => identityRepository.findApiKey(installationId, keyId),
      ),
      findApplicationSession: (installationId, tokenDigest, requestTime) =>
        identityEffect(
          "findApplicationSession",
          () => identityRepository.findApplicationSession(
            installationId,
            tokenDigest,
            requestTime,
          ),
        ),
      hasMembers: (installationId) => identityEffect(
        "hasMembers",
        () => identityRepository.hasMembers(installationId),
      ),
      listApiKeys: (installationId) => identityEffect(
        "listApiKeys",
        () => identityRepository.listApiKeys(installationId),
      ),
      listMembers: (installationId) => identityEffect(
        "listMembers",
        () => identityRepository.listMembers(installationId),
      ),
      revokeApiKey: (installationId, keyId, revokedAt, attribution) => identityEffectWithNotFound(
        "revokeApiKey",
        () => identityRepository.revokeApiKey(installationId, keyId, revokedAt, attribution),
      ),
      revokeApplicationSession: (installationId, tokenDigest, revokedAt) =>
        identityEffect(
          "revokeApplicationSession",
          () => identityRepository.revokeApplicationSession(
            installationId,
            tokenDigest,
            revokedAt,
          ),
        ),
      rotateApiKey: (installationId, previousKeyId, replacement, revokedAt, attribution) =>
        identityEffectWithConflictOrNotFound(
          "rotateApiKey",
          () => identityRepository.rotateApiKey(
            installationId,
            previousKeyId,
            replacement,
            revokedAt,
            attribution,
          ),
        ),
    },
    secrets: identitySecrets,
    sessionLifetimeMilliseconds: 12 * 60 * 60 * 1_000,
  });
  const authenticationLayer = Layer.effect(
    AuthenticationService,
    InstallationAccessService.use((installationAccess) => {
      const authenticateBearerWith = (
        externalVerifier: BearerCredentialVerifier | null,
      ): BearerCredentialVerifier["verify"] => (credential) => {
        const raw = Redacted.value(credential);
        if (
          adapters.apiToken !== null
          && credentialsEqual(raw, Redacted.value(adapters.apiToken))
        ) {
          return Effect.succeed(localPrincipal);
        }
        if (raw.startsWith("as_key_")) {
          return installationAccess.authenticateManagedApiKey(credential);
        }
        if (externalVerifier !== null) return externalVerifier.verify(credential);
        return Effect.fail(new AuthenticationRequired({
          message: "A valid Artifact Server API key is required.",
        }));
      };
      const authenticateMcpBearer = Effect.fn(
        "AuthenticationService.authenticateMcpBearer",
      )(function*(credential: Redacted.Redacted) {
        const raw = Redacted.value(credential);
        if (
          adapters.apiToken !== null
          && credentialsEqual(raw, Redacted.value(adapters.apiToken))
        ) {
          return {
            clientId: localPrincipal.id,
            expiresAt: Math.floor(adapters.clock.now().getTime() / 1_000) + 60,
            principal: localPrincipal,
            scopes: ["mcp"],
          };
        }
        if (raw.startsWith("as_key_")) {
          return {
            clientId: "artifact-server-managed-api-key",
            expiresAt: Math.floor(adapters.clock.now().getTime() / 1_000) + 60,
            principal: yield* installationAccess.authenticateManagedApiKey(credential),
            scopes: ["mcp"],
          };
        }
        if (adapters.externalMcpBearerVerifier !== null) {
          return {
            clientId: "external-bearer",
            expiresAt: Math.floor(adapters.clock.now().getTime() / 1_000) + 60,
            principal: yield* adapters.externalMcpBearerVerifier.verify(credential),
            scopes: ["mcp"],
          };
        }
        const verifier = adapters.externalMcpOAuthVerifier;
        if (verifier === null) {
          return yield* Effect.fail(new AuthenticationRequired({
            message: "A valid Artifact Server MCP credential is required.",
          }));
        }
        const verified = yield* verifier.verify(credential);
        let principal = yield* installationAccess.authenticateExternalSubject(
          verified.provider,
          verified.subject,
        );
        if (principal === null) {
          const identity = yield* verifier.resolveIdentity(verified, credential);
          principal = yield* installationAccess.authenticateExternalIdentity(identity);
        }
        return {
          clientId: verified.clientId ?? verified.subject,
          expiresAt: verified.expiresAt,
          principal,
          // The exact resource-bound audience grants access to this MCP
          // endpoint. WorkOS does not issue a separate product scope.
          scopes: ["mcp"],
        };
      });
      return Effect.succeed(AuthenticationService.of({
        authenticateApiBearer: authenticateBearerWith(
          adapters.externalApiBearerVerifier,
        ),
        authenticateApplicationSession: installationAccess.authenticateSession,
        authenticateMcpBearer,
      }));
    }),
  ).pipe(Layer.provideMerge(identityLayer));
  const interactiveLoginLayer = InteractiveLoginService.layer({
    attemptLifetimeMilliseconds: 10 * 60 * 1_000,
    clock: adapters.clock,
    provider: adapters.interactiveIdentityProvider,
    repository: {
      consume: (stateDigest, provider, consumedAt) =>
        loginAttemptEffect(
          "consumeLoginAttempt",
          () => identityRepository.consumeLoginAttempt(
            stateDigest,
            provider,
            consumedAt,
          ),
        ),
      create: (attempt) => identityEffect(
        "createLoginAttempt",
        () => identityRepository.createLoginAttempt(attempt),
      ),
    },
  }).pipe(Layer.provideMerge(identityLayer));
  const invitationLayer = InvitationService.layer({
    clock: adapters.clock,
    destinations: {
      describe: (destination) => Effect.tryPromise({
        try: async () => {
          const artifact = await adapters.repository.findArtifact(destination.projectId, destination.artifactId);
          if (artifact === null || artifact.deletedAt !== null) return null;
          const version = await adapters.repository.findVersionMetadata(
            destination.projectId,
            destination.artifactId,
            destination.versionId,
          );
          return version === null ? null : {artifactName: artifact.name, versionNumber: version.number};
        },
        catch: (cause) => repositoryFailure("findVersionRecord", cause),
      }),
    },
    enabled: adapters.interactiveIdentityProvider !== null,
    ids: {inviteId: () => `inv_${randomUUID()}`},
    installationId: adapters.installationId,
    repository: {
      createInvite: (record) => identityEffect("createInvite", () => identityRepository.createInvite(record)),
      findInvite: (installationId, inviteId) => identityEffect(
        "findInvite",
        () => identityRepository.findInvite(installationId, inviteId),
      ),
      findMember: (installationId, memberId) => identityEffect(
        "findMember",
        () => identityRepository.findMember(installationId, memberId),
      ),
      listInvites: (installationId) => identityEffect(
        "listInvites",
        () => identityRepository.listInvites(installationId),
      ),
      listMembers: (installationId) => identityEffect(
        "listMembers",
        () => identityRepository.listMembers(installationId),
      ),
      revokeInvite: (record) => identityEffectWithConflictOrNotFound(
        "revokeInvite",
        () => identityRepository.revokeInvite(record),
      ),
    },
    secrets: identitySecrets,
  });
  const authorizationLayer = AuthorizationService.layer({
    access: accessRepositoryEffects(adapters.access),
    clock,
    installationId: adapters.installationId,
    shareLinks: shareLinkRepositoryEffects(adapters.access),
  });
  const activityLayer = ActivityService.layer({
    directory: {
      listApiKeys: () => identityEffect(
        "listApiKeys",
        () => adapters.identityRepository.listApiKeys(adapters.installationId),
      ),
      listMembers: () => identityEffect(
        "listMembers",
        () => adapters.identityRepository.listMembers(adapters.installationId),
      ),
    },
    persistence: {
      countActivity: (query) =>
        Effect.tryPromise({
          try: () => adapters.repository.countActivity(query),
          catch: (cause) => repositoryFailure("countActivity", cause),
        }),
      listActivity: (query) =>
        Effect.tryPromise({
          try: () => adapters.repository.listActivity(query),
          catch: (cause) => repositoryFailure("listActivity", cause),
        }),
      summarizeActivity: (projectIds) =>
        Effect.tryPromise({
          try: () => adapters.repository.summarizeActivity(projectIds),
          catch: (cause) => repositoryFailure("summarizeActivity", cause),
        }),
    },
  }).pipe(Layer.provideMerge(authorizationLayer));
  const projectLayer = ProjectManagementService.layer(projectDependencies).pipe(
    Layer.provideMerge(authorizationLayer),
  );
  const projectGitHistoryLayer = ProjectGitHistoryService.layer(
    projectGitHistoryDependencies,
  ).pipe(Layer.provideMerge(Layer.mergeAll(authorizationLayer, projectLayer)));
  const gitHistoryAccessLayer = GitHistoryAccessService.layer(
    gitHistoryAccessDependencies,
  ).pipe(Layer.provideMerge(Layer.mergeAll(authorizationLayer, projectLayer)));

  const publishLayer = PublishArtifactService.layer(publishDependencies).pipe(
    Layer.provideMerge(authorizationLayer),
  );
  const stagedLayer = StagedUploadService.layer(stagedDependencies).pipe(
    Layer.provideMerge(Layer.mergeAll(publishLayer, projectLayer, preparationLayer)),
  );
  const cleanupLayer = createStagingCleanupLayer(adapters);
  const contentLayer = ContentAccessService.layer(contentDependencies).pipe(
    Layer.provideMerge(Layer.mergeAll(authorizationLayer, projectLayer)),
  );
  const managementLayer = ArtifactManagementService.layer(
    managementDependencies,
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(authorizationLayer, identityLayer, projectLayer),
    ),
  );
  const linked = adapters.linked;
  const linkedLayer = linked === undefined
    ? disabledLinkedArtifactLayer
    : LinkedArtifactService.layer({
      bindings: {
        commitCapturedVersion: (command) =>
          Effect.tryPromise({
            try: () => linked.bindings.commitCapturedVersion(command),
            catch: classifyCapturedCommitFailure,
          }),
        commitLinkedArtifact: (command) =>
          Effect.tryPromise({
            try: () => linked.bindings.commitLinkedArtifact(command),
            catch: classifyLinkedCommitFailure,
          }),
        findSourceBinding: (projectId, artifactId) =>
          Effect.tryPromise({
            try: () => linked.bindings.findSourceBinding(projectId, artifactId),
            catch: (cause) => repositoryFailure("linkedSource", cause),
          }),
        recordSourceFreshness: (command) =>
          Effect.tryPromise({
            try: () => linked.bindings.recordSourceFreshness(command),
            catch: (cause) => repositoryFailure("linkedSource", cause),
          }),
        relinkSource: (command) =>
          Effect.tryPromise({
            try: () => linked.bindings.relinkSource(command),
            catch: classifyRelinkFailure,
          }),
      },
      blobs: publishDependencies.blobs,
      clock,
      configuration: linked.configuration,
      engine: linked.engine,
      ids: adapters.ids,
      liveSessions: {
        createContentBootstrap: (command) =>
          contentDependencies.repository.createContentBootstrap(command),
        findContentSession: (tokenDigest, contentToken, requestTime) =>
          contentDependencies.repository.findContentSession(
            tokenDigest,
            contentToken,
            requestTime,
          ),
      },
      publication: {
        assertPublicationSourceReady: (source, manifestDigest, commitTime) =>
          publishDependencies.repository.assertPublicationSourceReady(
            source,
            manifestDigest,
            commitTime,
          ),
        findCurrentVersion: (projectId, artifactId) =>
          publishDependencies.repository.findCurrentVersion(
            projectId,
            artifactId,
          ),
        findIdempotentPublication: (projectId, idempotencyKey, inputDigest) =>
          publishDependencies.repository.findIdempotentPublication(
            projectId,
            idempotencyKey,
            inputDigest,
          ),
        findVersionRecord: (projectId, artifactId, versionId) =>
          contentDependencies.repository.findVersionRecord(
            projectId,
            artifactId,
            versionId,
          ),
      },
      secrets: contentDependencies.secrets,
    }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(authorizationLayer, projectLayer, stagedLayer, preparationLayer),
      ),
    );
  const commentLayer = ArtifactCommentService.layer(commentDependencies).pipe(
    Layer.provideMerge(
      Layer.mergeAll(authorizationLayer, projectLayer, linkedLayer),
    ),
  );
  const dispatchLayer = AgentDispatchService.layer(dispatchDependencies).pipe(
    Layer.provideMerge(Layer.mergeAll(authorizationLayer, projectLayer)),
  );
  const publicLinkAdministrationLayer = PublicLinkAdministrationService.layer(
    publicLinkAdministrationRepository,
  ).pipe(
    Layer.provideMerge(Layer.mergeAll(authorizationLayer, managementLayer)),
  );
  const comparisonLayer = CompareArtifactService.layer(
    comparisonDependencies,
  ).pipe(Layer.provideMerge(Layer.mergeAll(authorizationLayer, projectLayer)));
  const accessAdministrationLayer = AccessAdministrationService.layer({
    revokeContentSessions: (principalIds) => Effect.tryPromise({
      try: () => adapters.repository.revokeContentSessions(principalIds),
      catch: (cause) => repositoryFailure("revokeContentSessions", cause),
    }),
    access: accessRepositoryEffects(adapters.access),
    clock,
    ids: adapters.ids,
    installationId: adapters.installationId,
    listActiveShareLinks: (command) => shareLinkRepositoryEffects(adapters.access).listActiveShareLinks({
      ...command,
      installationId: adapters.installationId,
    }),
    listMembers: () => identityEffect(
      "listMembers",
      () => adapters.identityRepository.listMembers(adapters.installationId),
    ),
  }).pipe(Layer.provideMerge(Layer.mergeAll(authorizationLayer, managementLayer, projectLayer)));
  const shareLinkLayer = ShareLinkService.layer({
    access: accessRepositoryEffects(adapters.access),
    clock,
    ids: adapters.ids,
    installationId: adapters.installationId,
    shareLinks: shareLinkRepositoryEffects(adapters.access),
  }).pipe(Layer.provideMerge(Layer.mergeAll(authorizationLayer, managementLayer)));
  const guestReviewLayer = GuestReviewService.layer({
    access: accessRepositoryEffects(adapters.access),
    clock,
    findArtifact: (projectId, artifactId) => Effect.tryPromise({
      try: () => adapters.repository.findArtifact(projectId, artifactId),
      catch: (cause) => repositoryFailure("findArtifact", cause),
    }),
    findProject: (projectId) => Effect.tryPromise({
      try: () => adapters.repository.findProject(projectId),
      catch: (cause) => repositoryFailure("findProject", cause),
    }),
    findVersion: (projectId, artifactId, versionId) => Effect.tryPromise({
      try: () => adapters.repository.findVersionMetadata(projectId, artifactId, versionId),
      catch: (cause) => repositoryFailure("findVersionMetadata", cause),
    }),
    findSavedVersion: (projectId, artifactId, versionId) => Effect.tryPromise({
      try: () => adapters.repository.findVersionRecord(projectId, artifactId, versionId),
      catch: (cause) => repositoryFailure("findVersionRecord", cause),
    }),
    ids: adapters.ids,
    installationId: adapters.installationId,
    secrets: identitySecrets,
    shareLinks: shareLinkRepositoryEffects(adapters.access),
  }).pipe(Layer.provideMerge(Layer.mergeAll(authorizationLayer, commentLayer, contentLayer)));
  const storeReview = <A>(task: () => Promise<A>) => Effect.tryPromise({
    try: task, catch: (cause) => repositoryFailure("reviewSets", cause),
  });
  const reviewLayer = ReviewSetService.layer({
    clock,
    heads: (person) => storeReview(() => adapters.repository.reviewHeads(person)),
    at: (id, revision) => storeReview(() => adapters.repository.reviewAt(id, revision)),
    append: (record) => storeReview(() => adapters.repository.appendReview(record)),
    artifact: (pin) => storeReview(() => adapters.repository.findArtifact(pin.projectId, pin.artifactId)),
    version: (pin) => storeReview(() => adapters.repository.findVersionRecord(pin.projectId, pin.artifactId, pin.versionId)),
    text: (entry) => Effect.tryPromise({
      try: async () => new TextDecoder().decode(await readBlobBytes(adapters.blobs, entry)),
      catch: (cause) => new BlobStorageFailure({cause: redactedFailureCause(cause), operation: "open"}),
    }),
  }).pipe(Layer.provideMerge(authorizationLayer));
  const libraryLayer = LibraryCatalogService.layer({
    clock,
    findVersionRecord: (projectId, artifactId, versionId) =>
      Effect.tryPromise({
        try: () => adapters.repository.findVersionRecord(projectId, artifactId, versionId),
        catch: (cause) => repositoryFailure("findVersionRecord", cause),
      }),
    listArtifacts: (command) =>
      Effect.tryPromise({
        try: () => adapters.repository.listArtifacts(command),
        catch: (cause) => repositoryFailure("listArtifacts", cause),
      }),
    listProjects: () =>
      Effect.tryPromise({
        try: () => adapters.repository.listProjects(),
        catch: (cause) => repositoryFailure("listProjects", cause),
      }),
    pageDates: (requests) =>
      Effect.tryPromise({
        try: () => adapters.repository.libraryPageDates(requests),
        catch: (cause) => repositoryFailure("libraryPageDates", cause),
      }),
    readBlobText: (entry) =>
      Effect.tryPromise({
        try: async () => new TextDecoder().decode(await readBlobBytes(adapters.blobs, entry)),
        catch: (cause) => new BlobStorageFailure({cause: redactedFailureCause(cause), operation: "open"}),
      }),
  }).pipe(Layer.provideMerge(authorizationLayer));
  return Layer.mergeAll(
    accessAdministrationLayer,
    guestReviewLayer,
    shareLinkLayer,
    activityLayer,
    libraryLayer,
    reviewLayer,
    authenticationLayer,
    commentLayer,
    dispatchLayer,
    identityLayer,
    interactiveLoginLayer,
    invitationLayer,
    stagedLayer,
    preparationLayer,
    contentLayer,
    cleanupLayer,
    linkedLayer,
    managementLayer,
    publicLinkAdministrationLayer,
    comparisonLayer,
    gitHistoryAccessLayer,
    projectGitHistoryLayer,
    projectLayer,
    PrincipalActivityService.layer(principalActivity),
  );
}

/** Backward-compatible local composition name. */
export const createLocalApplicationLayer = createApplicationLayer;

function combineAbortSignals(
  fiberSignal: AbortSignal,
  deadlineSignal: AbortSignal | undefined,
): AbortSignal {
  return deadlineSignal === undefined
    ? fiberSignal
    : AbortSignal.any([fiberSignal, deadlineSignal]);
}

function identityEffect<A>(
  operation: IdentityRepositoryFailure["operation"],
  run: () => Promise<A>,
): Effect.Effect<A, IdentityRepositoryFailure> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => identityRepositoryFailure(operation, cause),
  });
}

function identityEffectWithConflict<A>(
  operation: IdentityRepositoryFailure["operation"],
  run: () => Promise<A>,
): Effect.Effect<A, IdentityConflict | IdentityRepositoryFailure> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => cause instanceof IdentityConflict
      ? cause
      : identityRepositoryFailure(operation, cause),
  });
}

function identityEffectWithNotFound<A>(
  operation: IdentityRepositoryFailure["operation"],
  run: () => Promise<A>,
): Effect.Effect<A, IdentityNotFound | IdentityRepositoryFailure> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => cause instanceof IdentityNotFound
      ? cause
      : identityRepositoryFailure(operation, cause),
  });
}

function identityEffectWithConflictOrNotFound<A>(
  operation: IdentityRepositoryFailure["operation"],
  run: () => Promise<A>,
): Effect.Effect<
  A,
  IdentityConflict | IdentityNotFound | IdentityRepositoryFailure
> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      cause instanceof IdentityConflict || cause instanceof IdentityNotFound
        ? cause
        : identityRepositoryFailure(operation, cause),
  });
}

function loginAttemptEffect<A>(
  operation: IdentityRepositoryFailure["operation"],
  run: () => Promise<A>,
): Effect.Effect<A, LoginAttemptRejected | IdentityRepositoryFailure> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => cause instanceof LoginAttemptRejected
      ? cause
      : identityRepositoryFailure(operation, cause),
  });
}

async function readBlobBytes(
  blobs: BlobStore,
  entry: ManifestEntry,
): Promise<Uint8Array> {
  const opened = await blobs.open(entry.sha256);
  if (opened.size !== entry.size) {
    await opened.body.cancel();
    throw new Error(
      `Stored blob ${entry.sha256} is ${opened.size} bytes but its manifest records ${entry.size}.`,
    );
  }
  const bytes = new Uint8Array(await new Response(opened.body).arrayBuffer());
  if (bytes.byteLength !== entry.size) {
    throw new Error(
      `Stored blob ${entry.sha256} yielded ${bytes.byteLength} bytes but its manifest records ${entry.size}.`,
    );
  }
  return bytes;
}

function credentialsEqual(actualToken: string, expectedToken: string): boolean {
  const actual = Buffer.from(actualToken);
  const expected = Buffer.from(expectedToken);
  return actual.byteLength === expected.byteLength &&
    timingSafeEqual(actual, expected);
}

function classifyLinkedCommitFailure(cause: unknown) {
  if (
    cause instanceof IdempotencyConflict || cause instanceof ProjectArchived
  ) return cause;
  return repositoryFailure("linkedSource", cause);
}

function classifyCapturedCommitFailure(cause: unknown) {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof IdempotencyConflict ||
    cause instanceof ProjectArchived ||
    cause instanceof PublishConflict
  ) {
    return cause;
  }
  return repositoryFailure("linkedSource", cause);
}

function classifyRelinkFailure(cause: unknown) {
  if (
    cause instanceof ArtifactNotFound || cause instanceof IdempotencyConflict
  ) return cause;
  return repositoryFailure("linkedSource", cause);
}

function classifySourceReadinessFailure(cause: unknown) {
  if (
    cause instanceof UploadNotFound ||
    cause instanceof UploadClosed ||
    cause instanceof UploadExpired ||
    cause instanceof UploadIncomplete
  ) {
    return cause;
  }
  return repositoryFailure("assertPublicationSourceReady", cause);
}

function classifyCommitNewFailure(cause: unknown) {
  if (
    cause instanceof IdempotencyConflict || cause instanceof ProjectArchived
  ) return cause;
  if (
    cause instanceof UploadNotFound ||
    cause instanceof UploadClosed ||
    cause instanceof UploadExpired ||
    cause instanceof UploadIncomplete
  ) {
    return cause;
  }
  return repositoryFailure("commitNewArtifact", cause);
}

function classifyCommitVersionFailure(cause: unknown) {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof IdempotencyConflict ||
    cause instanceof ProjectArchived ||
    cause instanceof PublishConflict
  ) {
    return cause;
  }
  if (
    cause instanceof UploadNotFound ||
    cause instanceof UploadClosed ||
    cause instanceof UploadExpired ||
    cause instanceof UploadIncomplete
  ) {
    return cause;
  }
  return repositoryFailure("commitVersion", cause);
}

function classifyChangeAccessFailure(cause: unknown):
  | ArtifactNotFound
  | ArtifactMutationConflict
  | IdempotencyConflict
  | ArtifactRepositoryFailure {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof ArtifactMutationConflict ||
    cause instanceof IdempotencyConflict
  ) {
    return cause;
  }
  return repositoryFailure("changeAccessSetting", cause);
}

function classifyChangeTagsFailure(cause: unknown):
  | ArtifactNotFound
  | ArtifactMutationConflict
  | IdempotencyConflict
  | ArtifactRepositoryFailure {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof ArtifactMutationConflict ||
    cause instanceof IdempotencyConflict
  ) {
    return cause;
  }
  return repositoryFailure("changeTags", cause);
}

function classifyRenameFailure(cause: unknown):
  | ArtifactNotFound
  | ArtifactMutationConflict
  | IdempotencyConflict
  | ArtifactRepositoryFailure {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof ArtifactMutationConflict ||
    cause instanceof IdempotencyConflict
  ) {
    return cause;
  }
  return repositoryFailure("renameArtifact", cause);
}

function classifyCandidateFailure(
  operation: "promoteCandidate" | "closeCandidate",
  cause: unknown,
): CandidateRepositoryFailure {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof CandidateNotOpen ||
    cause instanceof CandidateStale ||
    cause instanceof IdempotencyConflict ||
    cause instanceof VersionNotFound
  ) {
    return cause;
  }
  return repositoryFailure(operation, cause);
}

function classifyRestoreFailure(cause: unknown):
  | ArtifactNotFound
  | ArtifactMutationConflict
  | IdempotencyConflict
  | VersionNotFound
  | VersionNotRestorable
  | ArtifactRepositoryFailure {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof ArtifactMutationConflict ||
    cause instanceof IdempotencyConflict ||
    cause instanceof VersionNotFound ||
    cause instanceof VersionNotRestorable
  ) {
    return cause;
  }
  return repositoryFailure("restoreVersion", cause);
}

function classifyDeleteFailure(cause: unknown):
  | ArtifactNotFound
  | ArtifactMutationConflict
  | IdempotencyConflict
  | ArtifactRepositoryFailure {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof ArtifactMutationConflict ||
    cause instanceof IdempotencyConflict
  ) {
    return cause;
  }
  return repositoryFailure("deleteArtifact", cause);
}

function dispatchEffect<A>(
  operation: ArtifactRepositoryFailure["operation"],
  run: () => Promise<A>,
): Effect.Effect<A, AgentDispatchRepositoryFailure> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => classifyDispatchFailure(operation, cause),
  });
}

function classifyDispatchFailure(
  operation: ArtifactRepositoryFailure["operation"],
  cause: unknown,
): AgentDispatchRepositoryFailure {
  if (
    cause instanceof AgentDispatchNotFound ||
    cause instanceof AgentNotFound ||
    cause instanceof DispatchStateConflict ||
    cause instanceof IdempotencyConflict ||
    cause instanceof InvalidDispatch
  ) {
    return cause;
  }
  return repositoryFailure(operation, cause);
}

function commentEffect<A>(
  operation: ArtifactRepositoryFailure["operation"],
  run: () => Promise<A>,
): Effect.Effect<A, CommentRepositoryFailure> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => classifyCommentFailure(operation, cause),
  });
}

function classifyCommentFailure(
  operation: ArtifactRepositoryFailure["operation"],
  cause: unknown,
): CommentRepositoryFailure {
  if (
    cause instanceof ArtifactNotFound ||
    cause instanceof CommentNotFound ||
    cause instanceof CommentResolved ||
    cause instanceof DispatchStateConflict ||
    cause instanceof IdempotencyConflict ||
    cause instanceof InvalidComment ||
    cause instanceof VersionNotFound
  ) {
    return cause;
  }
  return repositoryFailure(operation, cause);
}

/** Lift the access store into Effect with redacted repository failures. */
export function accessRepositoryEffects(access: AccessRepository): AccessRepositoryEffects {
  const read = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({try: run, catch: (cause) => repositoryFailure("readAccess", cause)});
  const write = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({try: run, catch: (cause) => repositoryFailure("writeAccess", cause)});
  return {
    deleteGrant: (command) => write(() => access.deleteGrant(command)),
    findSubjectGrants: (command) => read(() => access.findSubjectGrants(command)),
    listMemberGrants: (installationId, memberId) => read(() => access.listMemberGrants(installationId, memberId)),
    listProjectAccess: (installationId) => read(() => access.listProjectAccess(installationId)),
    listProjectGrants: (installationId, projectId) => read(() => access.listProjectGrants(installationId, projectId)),
    readAccessPolicy: (installationId) => read(() => access.readAccessPolicy(installationId)),
    readProjectAccess: (installationId, projectId) => read(() => access.readProjectAccess(installationId, projectId)),
    upsertGrant: (command) => write(() => access.upsertGrant(command)),
    writeAccessPolicy: (command) => write(() => access.writeAccessPolicy(command)),
    writeProjectAccess: (command) => write(() => access.writeProjectAccess(command)),
  };
}

/** Lift the share-link store into Effect with redacted repository failures. */
export function shareLinkRepositoryEffects(store: ShareLinkRepository): ShareLinkRepositoryEffects {
  const read = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({try: run, catch: (cause) => repositoryFailure("readAccess", cause)});
  const write = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({try: run, catch: (cause) => repositoryFailure("writeAccess", cause)});
  return {
    createGuest: (command) => write(() => store.createGuest(command)),
    createShareLink: (command) => write(() => store.createShareLink(command)),
    findGuest: (installationId, guestId) => read(() => store.findGuest(installationId, guestId)),
    findGuestSession: (installationId, tokenDigest) => read(() => store.findGuestSession(installationId, tokenDigest)),
    findShareLink: (installationId, linkId) => read(() => store.findShareLink(installationId, linkId)),
    findShareLinkByToken: (token) => read(() => store.findShareLinkByToken(token)),
    listActiveShareLinks: (command) => read(() => store.listActiveShareLinks(command)),
    listArtifactShareLinks: (installationId, projectId, artifactId) =>
      read(() => store.listArtifactShareLinks(installationId, projectId, artifactId)),
    revokeArtifactShareLinks: (command) => write(() => store.revokeArtifactShareLinks(command)),
    revokeShareLink: (command) => write(() => store.revokeShareLink(command)),
    rotateShareLink: (command) => write(() => store.rotateShareLink(command)),
    setGuestIdentity: (command) => write(() => store.setGuestIdentity(command)),
    updateShareLink: (command) => write(() => store.updateShareLink(command)),
  };
}

// A failed span renders its whole cause chain, including a driver error's
// stack and properties (a Postgres `detail` names the conflicting value), so
// repository failures carry the redacted copy that operator logs already print.
/** The adapters one expired-staging cleanup pass needs, and nothing that authenticates. */
export interface StagingCleanupAdapters {
  readonly blobs: Pick<BlobStore, "open">;
  readonly clock: Clock;
  readonly repository: Pick<
    StagedUploadRepository,
    | "claimExpiredStagedUploadForCleanup"
    | "committedStagingCleanup"
    | "listExpiredStagedUploads"
    | "releaseStagedUploadCleanupClaim"
    | "removeExpiredStagedFile"
    | "removeExpiredStagedUpload"
  >;
  readonly staging: Pick<StagingStore, "remove">;
  readonly stagingCleanupPolicy?: {
    readonly concurrency: number;
    readonly settleDelayMilliseconds: number;
  };
}

/** Build only the expired-staging cleanup service over storage and persistence adapters. */
export function createStagingCleanupLayer(
  adapters: StagingCleanupAdapters,
): Layer.Layer<ExpiredStagingCleanupService> {
  const clock = {
    now: Effect.sync(() => DateTime.makeUnsafe(adapters.clock.now())),
  };
  const cleanupDependencies: ExpiredStagingCleanupDependencies = {
    clock,
    concurrency: adapters.stagingCleanupPolicy?.concurrency ??
      defaultStagingCleanupPolicy.concurrency,
    repository: expiredStagingCleanupRepository(adapters.repository),
    settleDelayMilliseconds:
      adapters.stagingCleanupPolicy?.settleDelayMilliseconds ??
        defaultStagingCleanupPolicy.settleDelayMilliseconds,
    storage: {
      remove: (uploadId, storageToken) =>
        Effect.tryPromise({
          try: () => adapters.staging.remove(uploadId, storageToken),
          catch: (cause) =>
            new StagingStorageFailure({cause: redactedFailureCause(cause), operation: "remove"}),
        }),
    },
  };
  const committed = adapters.repository.committedStagingCleanup;
  if (committed !== undefined) {
    Object.assign(cleanupDependencies, {committed: {
      openBlob: (sha256: string) => Effect.tryPromise({
        try: () => adapters.blobs.open(sha256),
        catch: (cause) => new BlobStorageFailure({cause: redactedFailureCause(cause), operation: "open"}),
      }),
      repository: committed,
    }});
  }
  return ExpiredStagingCleanupService.layer(cleanupDependencies);
}

function expiredStagingCleanupRepository(
  repository: StagingCleanupAdapters["repository"],
): ExpiredStagingCleanupDependencies["repository"] {
  return {
    claimExpiredStagedUploadForCleanup: (
      uploadId,
      expiredBefore,
      now,
      staleClaimBefore,
    ) =>
      Effect.tryPromise({
        try: () => repository.claimExpiredStagedUploadForCleanup(
          uploadId,
          expiredBefore,
          now,
          staleClaimBefore,
        ),
        catch: (cause) => repositoryFailure(
          "claimExpiredStagedUploadForCleanup",
          cause,
        ),
      }),
    releaseStagedUploadCleanupClaim: (uploadId, claimedAt, staleClaimBefore) =>
      Effect.tryPromise({
        try: () => repository.releaseStagedUploadCleanupClaim(
          uploadId,
          claimedAt,
          staleClaimBefore,
        ),
        catch: (cause) => repositoryFailure(
          "releaseStagedUploadCleanupClaim",
          cause,
        ),
      }),
    listExpiredStagedUploads: (expiredBefore, now, limit) =>
      Effect.tryPromise({
        try: () => repository.listExpiredStagedUploads(
          expiredBefore,
          now,
          limit,
        ),
        catch: (cause) => repositoryFailure(
          "listExpiredStagedUploads",
          cause,
        ),
      }),
    removeExpiredStagedFile: (uploadId, storageToken, expiredBefore, now) =>
      Effect.tryPromise({
        try: () => repository.removeExpiredStagedFile(
          uploadId,
          storageToken,
          expiredBefore,
          now,
        ),
        catch: (cause) => repositoryFailure(
          "removeExpiredStagedFile",
          cause,
        ),
      }),
    removeExpiredStagedUpload: (uploadId, expiredBefore, now) =>
      Effect.tryPromise({
        try: () => repository.removeExpiredStagedUpload(
          uploadId,
          expiredBefore,
          now,
        ),
        catch: (cause) => repositoryFailure(
          "removeExpiredStagedUpload",
          cause,
        ),
      }),
  };
}

function repositoryFailure(
  operation: ArtifactRepositoryFailure["operation"],
  cause: unknown,
): ArtifactRepositoryFailure {
  return new ArtifactRepositoryFailure({cause: redactedFailureCause(cause), operation});
}

function identityRepositoryFailure(
  operation: IdentityRepositoryFailure["operation"],
  cause: unknown,
): IdentityRepositoryFailure {
  return new IdentityRepositoryFailure({cause: redactedFailureCause(cause), operation});
}
