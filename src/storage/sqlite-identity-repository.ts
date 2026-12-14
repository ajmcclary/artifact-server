import {sqliteKeyProjectScopeColumnSql} from "./access-schema.js";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import { z } from "zod";

import {
  IdentityConflict,
  IdentityNotFound,
  LoginAttemptRejected,
} from "../core/errors.js";
import type {
  CreateInviteRecord,
  InvitationRepository,
  RedeemInviteRecord,
  RedeemInviteResult,
  RevokeInviteRecord,
} from "../core/invitation-ports.js";
import {
  type Invite,
  inviteStatus,
  inviteStatuses,
  type ListedInvite,
  redemptionRefusal,
  type StoredInvite,
} from "../core/invitations.js";
import {
  inviteAdmitAction,
  inviteCreateAction,
  inviteInsertColumns,
  inviteInsertValues,
  inviteRedeemAction,
  inviteRevokeAction,
  inviteRowSchema,
  inviteSelectColumns,
  listedInviteFromRow,
  listedInviteRowSchema,
  storedInviteFromRow,
  withoutInviteDigest,
} from "./invitation-rows.js";
import {
  admissionMethodCheckSql,
  membersAcceptInviteAdmission,
  sqliteInvitesIndexSql,
  sqliteInvitesTableSql,
  sqliteMemberAdmissionWidenStatements,
} from "./invitation-schema.js";
import {
  type ApplicationSession,
  type InstallationMember,
  type ListedApiKey,
  type ListedMember,
  type LoginAttempt,
  type ManagedApiKey,
  memberStatuses,
  type StoredManagedApiKey,
} from "../core/installation-identity.js";
import {
  membershipRoles,
  principalCapabilities,
  principalKinds,
} from "../core/identity.js";
import {
  type ActionAttribution,
  systemAttribution,
} from "../core/action-attribution.js";
import {memberAdmissions} from "../core/identity-ports.js";
import {principalActivityThreshold} from "../core/principal-activity.js";
import {
  type ActionInsert,
  attributedInsert,
  memberReactivationAction,
  positionalActionInsertSql,
  positionalActionValues,
} from "./action-insert.js";
import {requiredSqliteSchemaVersion} from "./sqlite-schema.js";
import type {
  AdmitMemberRecord,
  BindExternalIdentityRecord,
  BootstrapManagedApiKeyRepository,
  CreateApplicationSessionRecord,
} from "../core/identity-ports.js";

const membershipRoleSchema = z.enum([
  membershipRoles.administrator,
  membershipRoles.member,
]);
const memberStatusSchema = z.enum([
  memberStatuses.active,
  memberStatuses.inactive,
]);
const principalKindSchema = z.enum([
  principalKinds.human,
  principalKinds.service,
]);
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
const memberRowSchema = z.object({
  createdAt: z.string(),
  displayName: z.string(),
  email: z.string(),
  id: z.string(),
  installationId: z.string(),
  role: membershipRoleSchema,
  status: memberStatusSchema,
  updatedAt: z.string(),
});
const listedMemberRowSchema = memberRowSchema.extend({
  admittedHow: z.enum([
    memberAdmissions.automatic,
    memberAdmissions.invite,
    memberAdmissions.manual,
    memberAdmissions.owner,
  ]).nullable(),
  admittedByName: z.string().nullable(),
  lastActiveAt: z.string().nullable(),
});
const listedApiKeyRowSchema = z.object({
  lastUsedAt: z.string().nullable(),
  ownerName: z.string().nullable(),
  revokedByName: z.string().nullable(),
});
const sessionRowSchema = z.object({
  createdAt: z.string(),
  csrfDigest: z.string(),
  expiresAt: z.string(),
  id: z.string(),
  installationId: z.string(),
  memberCreatedAt: z.string(),
  memberDisplayName: z.string(),
  memberEmail: z.string(),
  memberId: z.string(),
  memberRole: membershipRoleSchema,
  memberStatus: memberStatusSchema,
  memberUpdatedAt: z.string(),
  revokedAt: z.string().nullable(),
  tokenDigest: z.string(),
});
const apiKeyRowSchema = z.object({
  authorizedByPrincipalId: z.string(),
  capabilitiesJson: z.string(),
  projectIdsJson: z.string(),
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
  secretDigest: z.string(),
});
const loginAttemptRowSchema = z.object({
  codeVerifier: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  inviteId: z.string().nullable(),
  nonce: z.string().nullable(),
  provider: z.string(),
  returnTo: z.string(),
  stateDigest: z.string(),
});
const presenceRowSchema = z.object({present: z.union([z.literal(0), z.literal(1)])});
const countRowSchema = z.object({count: z.number().int().nonnegative()});

/** SQLite persistence for installation membership, sessions, and API keys. */
export class SqliteIdentityRepository implements BootstrapManagedApiKeyRepository, InvitationRepository {
  readonly #database: DatabaseSync;

  constructor(databasePath: string) {
    this.#database = new DatabaseSync(databasePath, {
      allowExtension: false,
      enableForeignKeyConstraints: true,
      timeout: 5_000,
    });
    this.#database.enableDefensive(true);
    this.#database.exec("PRAGMA journal_mode = WAL;");
    this.#database.exec("PRAGMA synchronous = FULL;");
    this.#migrate();
  }

  close(): void {
    this.#database.close();
  }

  async hasMembers(installationId: string): Promise<boolean> {
    const row = this.#database.prepare(`
      SELECT EXISTS(
        SELECT 1 FROM installation_members WHERE installation_id = ?
      ) AS present
    `).get(installationId);
    return presenceRowSchema.parse(row).present === 1;
  }

  async admitMember(command: AdmitMemberRecord): Promise<InstallationMember> {
    try {
      this.#inTransaction(() => {
        this.#insertMember(command);
        this.#insertAction(attributedInsert(command.attribution, {
          action: "member_admit",
          createdAt: command.createdAt,
          detail: {how: command.admittedHow, role: command.role, subjectName: command.displayName},
          idempotencyKey: `member_admit:${command.id}`,
          projectId: null,
          subjectId: command.id,
        }));
      });
    } catch (cause) {
      if (isSqliteConstraint(cause)) {
        throw new IdentityConflict({
          message: "That email is already admitted to this installation.",
        });
      }
      throw cause;
    }
    const member = await this.findMember(command.installationId, command.id);
    if (member === null) throw new Error("The admitted member was not persisted.");
    return member;
  }

  #insertMember(command: AdmitMemberRecord): void {
    this.#database.prepare(`
      INSERT INTO installation_members (
        id, installation_id, email, display_name, role, status,
        created_at, updated_at, admitted_by_principal_id, admission_method
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      command.id,
      command.installationId,
      command.email,
      command.displayName,
      command.role,
      memberStatuses.active,
      command.createdAt,
      command.createdAt,
      command.attribution.principalId,
      command.admittedHow,
    );
  }

  async createInvite(record: CreateInviteRecord): Promise<Invite> {
    this.#inTransaction(() => {
      this.#database.prepare(`
        INSERT INTO installation_invites (${inviteInsertColumns})
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(...inviteInsertValues(record.invite));
      this.#insertAction(inviteCreateAction(record.invite, record.attribution));
    });
    return withoutInviteDigest(record.invite);
  }

  async findInvite(installationId: string, inviteId: string): Promise<StoredInvite | null> {
    return this.#findInvite(installationId, inviteId);
  }

  #findInvite(installationId: string, inviteId: string): StoredInvite | null {
    const row = this.#database.prepare(`
      SELECT ${inviteSelectColumns("i")}
      FROM installation_invites AS i
      WHERE i.installation_id = ? AND i.id = ?
    `).get(installationId, inviteId);
    return row === undefined ? null : storedInviteFromRow(inviteRowSchema.parse(row));
  }

  async listInvites(installationId: string): Promise<readonly ListedInvite[]> {
    const rows = this.#database.prepare(`
      SELECT ${inviteSelectColumns("i")}, creator.display_name AS "createdByName"
      FROM installation_invites AS i
      LEFT JOIN installation_members AS creator
        ON creator.installation_id = i.installation_id AND creator.id = i.created_by_principal_id
      WHERE i.installation_id = ?
      ORDER BY i.created_at DESC, i.id DESC
      LIMIT 200
    `).all(installationId);
    return rows.map((row) => listedInviteFromRow(listedInviteRowSchema.parse(row)));
  }

  async revokeInvite(record: RevokeInviteRecord): Promise<Invite> {
    return this.#inTransaction(() => {
      const existing = this.#findInvite(record.installationId, record.inviteId);
      if (existing === null) {
        throw new IdentityNotFound({message: "The invite does not exist."});
      }
      if (inviteStatus(existing, new Date(record.revokedAt)) !== inviteStatuses.active) {
        throw new IdentityConflict({message: "Only an active invite can be revoked."});
      }
      this.#database.prepare(`
        UPDATE installation_invites
        SET revoked_at = ?, revoked_by_principal_id = ?
        WHERE installation_id = ? AND id = ? AND revoked_at IS NULL
      `).run(
        record.revokedAt,
        record.attribution.principalId,
        record.installationId,
        record.inviteId,
      );
      this.#insertAction(inviteRevokeAction(existing, record.attribution, record.revokedAt));
      const revoked = this.#findInvite(record.installationId, record.inviteId);
      if (revoked === null) throw new Error("The revoked invite was not persisted.");
      return withoutInviteDigest(revoked);
    });
  }

  async redeemInvite(record: RedeemInviteRecord): Promise<RedeemInviteResult> {
    const {admission} = record;
    try {
      return this.#inTransaction((): RedeemInviteResult => {
        const invite = this.#findInvite(admission.installationId, record.inviteId);
        const refusal = redemptionRefusal(invite, record.email, record.redeemedAt);
        if (invite === null || refusal !== null) {
          return {
            kind: "refused",
            outcome: refusal === null || refusal === "unverified" ? "invalid" : refusal,
          };
        }
        const updated = this.#database.prepare(`
          UPDATE installation_invites
          SET use_count = use_count + 1, last_redeemed_member_id = ?
          WHERE installation_id = ? AND id = ? AND revoked_at IS NULL
            AND expires_at > ? AND use_count < max_uses
        `).run(admission.id, admission.installationId, record.inviteId, record.redeemedAt);
        if (updated.changes !== 1) return {kind: "refused", outcome: "used"};
        this.#insertMember(admission);
        this.#insertAction(inviteAdmitAction(admission, invite.id));
        this.#database.prepare(`
          INSERT INTO external_identities (provider, subject, member_id, email, bound_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          record.binding.provider,
          record.binding.subject,
          record.binding.memberId,
          record.binding.email,
          record.binding.boundAt,
        );
        this.#insertAction(inviteRedeemAction(invite, admission, record.redeemedAt));
        const member = this.#findMember(admission.installationId, admission.id);
        if (member === null) throw new Error("The admitted member was not persisted.");
        return {kind: "admitted", member};
      });
    } catch (cause) {
      if (isSqliteConstraint(cause)) return {kind: "refused", outcome: "account_unavailable"};
      throw cause;
    }
  }

  #insertAction(insert: ActionInsert): void {
    this.#database.prepare(positionalActionInsertSql).run(...positionalActionValues(insert));
  }

  /** Run one identity mutation and its action in a single SQLite transaction. */
  #inTransaction<Result>(operation: () => Result): Result {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const result = operation();
      this.#database.exec("COMMIT;");
      return result;
    } catch (cause) {
      this.#database.exec("ROLLBACK;");
      throw cause;
    }
  }

  async listMembers(installationId: string): Promise<readonly ListedMember[]> {
    const rows = this.#database.prepare(`
      SELECT
        member.id,
        member.installation_id AS installationId,
        member.email,
        member.display_name AS displayName,
        member.role,
        member.status,
        member.created_at AS createdAt,
        member.updated_at AS updatedAt,
        member.last_active_at AS lastActiveAt,
        member.admission_method AS admittedHow,
        admitter.display_name AS admittedByName
      FROM installation_members AS member
      LEFT JOIN installation_members AS admitter
        ON admitter.installation_id = member.installation_id
        AND admitter.id = member.admitted_by_principal_id
      WHERE member.installation_id = ?
      ORDER BY member.created_at ASC, member.id ASC
    `).all(installationId);
    return rows.map((row) => listedMemberRowSchema.parse(row));
  }

  async findMember(
    installationId: string,
    memberId: string,
  ): Promise<InstallationMember | null> {
    return this.#findMember(installationId, memberId);
  }

  #findMember(
    installationId: string,
    memberId: string,
  ): InstallationMember | null {
    const row = this.#database.prepare(`
      SELECT
        id,
        installation_id AS installationId,
        email,
        display_name AS displayName,
        role,
        status,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM installation_members
      WHERE installation_id = ? AND id = ?
    `).get(installationId, memberId);
    return row === undefined ? null : memberRowSchema.parse(row);
  }

  async findActiveMemberByEmail(
    installationId: string,
    email: string,
  ): Promise<InstallationMember | null> {
    const row = this.#database.prepare(`
      SELECT
        id,
        installation_id AS installationId,
        email,
        display_name AS displayName,
        role,
        status,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM installation_members
      WHERE installation_id = ? AND email = ? AND status = ?
    `).get(installationId, email, memberStatuses.active);
    return row === undefined ? null : memberRowSchema.parse(row);
  }

  async findActiveMemberByExternalIdentity(
    installationId: string,
    provider: string,
    subject: string,
  ): Promise<InstallationMember | null> {
    const row = this.#database.prepare(`
      SELECT
        member.id,
        member.installation_id AS installationId,
        member.email,
        member.display_name AS displayName,
        member.role,
        member.status,
        member.created_at AS createdAt,
        member.updated_at AS updatedAt
      FROM external_identities AS external
      JOIN installation_members AS member ON member.id = external.member_id
      WHERE
        member.installation_id = ? AND external.provider = ? AND
        external.subject = ? AND member.status = ?
    `).get(installationId, provider, subject, memberStatuses.active);
    return row === undefined ? null : memberRowSchema.parse(row);
  }

  async bindExternalIdentity(command: BindExternalIdentityRecord): Promise<void> {
    try {
      const result = this.#database.prepare(`
        INSERT INTO external_identities (
          provider, subject, member_id, email, bound_at
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(provider, subject) DO UPDATE SET
          email = excluded.email,
          bound_at = excluded.bound_at
        WHERE external_identities.member_id = excluded.member_id
      `).run(
        command.provider,
        command.subject,
        command.memberId,
        command.email,
        command.boundAt,
      );
      if (result.changes !== 1) {
        throw new IdentityConflict({
          message: "That external identity is already bound to another member.",
        });
      }
    } catch (cause) {
      if (isSqliteConstraint(cause)) {
        throw new IdentityConflict({
          message: "That external identity is already bound to another member.",
        });
      }
      throw cause;
    }
  }

  async deactivateMember(
    installationId: string,
    memberId: string,
    updatedAt: string,
    attribution: ActionAttribution,
  ): Promise<InstallationMember> {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.#findMember(installationId, memberId);
      if (existing === null) {
        throw new IdentityNotFound({message: "The member does not exist."});
      }
      if (
        existing.status === memberStatuses.active &&
        existing.role === membershipRoles.administrator
      ) {
        const activeAdministratorCount = countRowSchema.parse(
          this.#database.prepare(`
          SELECT COUNT(*) AS count
          FROM installation_members
          WHERE installation_id = ? AND role = ? AND status = ?
          `).get(
            installationId,
            membershipRoles.administrator,
            memberStatuses.active,
          ),
        );
        if (activeAdministratorCount.count <= 1) {
          throw new IdentityConflict({
            message: "The installation must retain one active administrator.",
          });
        }
      }
      this.#database.prepare(`
        UPDATE installation_members
        SET status = ?, updated_at = ?
        WHERE installation_id = ? AND id = ?
      `).run(memberStatuses.inactive, updatedAt, installationId, memberId);
      this.#database.prepare(`
        UPDATE application_sessions
        SET revoked_at = COALESCE(revoked_at, ?)
        WHERE installation_id = ? AND member_id = ?
      `).run(updatedAt, installationId, memberId);
      this.#database.prepare(`
        UPDATE managed_api_keys
        SET revoked_at = COALESCE(revoked_at, ?)
        WHERE
          installation_id = ? AND principal_kind = ? AND principal_id = ?
      `).run(updatedAt, installationId, principalKinds.human, memberId);
      if (existing.status === memberStatuses.active) {
        this.#insertAction(attributedInsert(attribution, {
          action: "member_deactivate",
          createdAt: updatedAt,
          detail: {subjectName: existing.displayName},
          idempotencyKey: `member_deactivate:${memberId}:${updatedAt}`,
          projectId: null,
          subjectId: memberId,
        }));
      }
      this.#database.exec("COMMIT;");
      return {...existing, status: memberStatuses.inactive, updatedAt};
    } catch (cause) {
      this.#database.exec("ROLLBACK;");
      throw cause;
    }
  }

  async reactivateMember(
    installationId: string,
    memberId: string,
    updatedAt: string,
    attribution: ActionAttribution,
  ): Promise<InstallationMember> {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.#findMember(installationId, memberId);
      if (existing === null) {
        throw new IdentityNotFound({message: "The member does not exist."});
      }
      if (existing.status === memberStatuses.active) {
        this.#database.exec("COMMIT;");
        return existing;
      }
      this.#database.prepare(`
        UPDATE installation_members SET status = ?, updated_at = ?
        WHERE installation_id = ? AND id = ?
      `).run(memberStatuses.active, updatedAt, installationId, memberId);
      this.#insertAction(memberReactivationAction(existing, updatedAt, attribution));
      this.#database.exec("COMMIT;");
      return {...existing, status: memberStatuses.active, updatedAt};
    } catch (cause) {
      this.#database.exec("ROLLBACK;");
      throw cause;
    }
  }

  async createApplicationSession(
    command: CreateApplicationSessionRecord,
  ): Promise<ApplicationSession> {
    this.#database.prepare(`
      INSERT INTO application_sessions (
        id, installation_id, member_id, token_digest, csrf_digest,
        created_at, expires_at, revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      command.id,
      command.installationId,
      command.memberId,
      command.tokenDigest,
      command.csrfDigest,
      command.createdAt,
      command.expiresAt,
    );
    const session = await this.findApplicationSession(
      command.installationId,
      command.tokenDigest,
      command.createdAt,
    );
    if (session === null) throw new Error("The application session was not persisted.");
    return session;
  }

  async findApplicationSession(
    installationId: string,
    tokenDigest: string,
    requestTime: string,
  ): Promise<ApplicationSession | null> {
    const row = this.#database.prepare(`
      SELECT
        session.id,
        session.installation_id AS installationId,
        session.token_digest AS tokenDigest,
        session.csrf_digest AS csrfDigest,
        session.created_at AS createdAt,
        session.expires_at AS expiresAt,
        session.revoked_at AS revokedAt,
        member.id AS memberId,
        member.email AS memberEmail,
        member.display_name AS memberDisplayName,
        member.role AS memberRole,
        member.status AS memberStatus,
        member.created_at AS memberCreatedAt,
        member.updated_at AS memberUpdatedAt
      FROM application_sessions AS session
      JOIN installation_members AS member ON member.id = session.member_id
      WHERE
        session.installation_id = ? AND session.token_digest = ? AND
        session.revoked_at IS NULL AND session.expires_at > ? AND
        member.status = ?
    `).get(
      installationId,
      tokenDigest,
      requestTime,
      memberStatuses.active,
    );
    if (row === undefined) return null;
    const parsed = sessionRowSchema.parse(row);
    return {
      createdAt: parsed.createdAt,
      csrfDigest: parsed.csrfDigest,
      expiresAt: parsed.expiresAt,
      id: parsed.id,
      installationId: parsed.installationId,
      member: {
        createdAt: parsed.memberCreatedAt,
        displayName: parsed.memberDisplayName,
        email: parsed.memberEmail,
        id: parsed.memberId,
        installationId: parsed.installationId,
        role: parsed.memberRole,
        status: parsed.memberStatus,
        updatedAt: parsed.memberUpdatedAt,
      },
      revokedAt: parsed.revokedAt,
      tokenDigest: parsed.tokenDigest,
    };
  }

  async revokeApplicationSession(
    installationId: string,
    tokenDigest: string,
    revokedAt: string,
  ): Promise<void> {
    this.#database.prepare(`
      UPDATE application_sessions
      SET revoked_at = COALESCE(revoked_at, ?)
      WHERE installation_id = ? AND token_digest = ?
    `).run(revokedAt, installationId, tokenDigest);
  }

  async createApiKey(
    key: StoredManagedApiKey,
    attribution: ActionAttribution,
  ): Promise<ManagedApiKey> {
    this.#inTransaction(() => {
      this.#insertApiKey(key);
      this.#insertKeyIssue(key, attribution, "administrator");
    });
    return withoutSecretDigest(key);
  }

  #insertKeyIssue(
    key: StoredManagedApiKey,
    attribution: ActionAttribution,
    how: "administrator" | "bootstrap",
  ): void {
    this.#insertAction(attributedInsert(attribution, {
      action: "key_issue",
      createdAt: key.createdAt,
      detail: {
        capabilities: key.capabilities,
        how,
        ownerPrincipalId: key.principalId,
        subjectName: key.name,
      },
      idempotencyKey: `key_issue:${key.id}`,
      projectId: null,
      subjectId: key.id,
    }));
  }

  async initializeBootstrapApiKey(
    key: StoredManagedApiKey,
  ): Promise<StoredManagedApiKey> {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.#findApiKey(key.installationId, key.id);
      if (existing !== null) {
        this.#database.exec("COMMIT;");
        return existing;
      }
      const state = countRowSchema.parse(this.#database.prepare(`
        SELECT (
          (SELECT COUNT(*) FROM installation_members WHERE installation_id = ?)
          + (SELECT COUNT(*) FROM managed_api_keys WHERE installation_id = ?)
        ) AS count
      `).get(key.installationId, key.installationId));
      if (state.count > 0) {
        throw new IdentityConflict({
          message:
            "The private-team bootstrap key id cannot change after installation identity exists.",
        });
      }
      this.#insertApiKey(key);
      this.#insertKeyIssue(key, systemAttribution, "bootstrap");
      this.#database.exec("COMMIT;");
      return key;
    } catch (cause) {
      this.#database.exec("ROLLBACK;");
      throw cause;
    }
  }

  async findApiKey(
    installationId: string,
    keyId: string,
  ): Promise<StoredManagedApiKey | null> {
    return this.#findApiKey(installationId, keyId);
  }

  #findApiKey(
    installationId: string,
    keyId: string,
  ): StoredManagedApiKey | null {
    const row = this.#database.prepare(`
      SELECT
        id,
        installation_id AS installationId,
        name,
        prefix,
        secret_digest AS secretDigest,
        principal_id AS principalId,
        principal_kind AS principalKind,
        capabilities_json AS capabilitiesJson, project_ids_json AS projectIdsJson,
        authorized_by_principal_id AS authorizedByPrincipalId,
        created_at AS createdAt,
        expires_at AS expiresAt,
        revoked_at AS revokedAt,
        rotated_from_id AS rotatedFromId
      FROM managed_api_keys
      WHERE installation_id = ? AND id = ?
    `).get(installationId, keyId);
    return row === undefined ? null : parseApiKey(row);
  }

  async listApiKeys(installationId: string): Promise<readonly ListedApiKey[]> {
    const rows = this.#database.prepare(`
      SELECT
        managed.id,
        managed.installation_id AS installationId,
        managed.name,
        managed.prefix,
        managed.secret_digest AS secretDigest,
        managed.principal_id AS principalId,
        managed.principal_kind AS principalKind,
        managed.capabilities_json AS capabilitiesJson, managed.project_ids_json AS projectIdsJson,
        managed.authorized_by_principal_id AS authorizedByPrincipalId,
        managed.created_at AS createdAt,
        managed.expires_at AS expiresAt,
        managed.revoked_at AS revokedAt,
        managed.rotated_from_id AS rotatedFromId,
        managed.last_used_at AS lastUsedAt,
        owner.display_name AS ownerName,
        (
          SELECT entry.actor_name FROM actions AS entry
          WHERE (entry.action = 'key_revoke' AND entry.subject_id = managed.id)
            -- A rotation's subject is the replacement; it revoked the key it replaced.
            OR (entry.action = 'key_rotate' AND entry.subject_id IN (
              SELECT replacement.id FROM managed_api_keys AS replacement
              WHERE replacement.rotated_from_id = managed.id
            ))
          ORDER BY entry.created_at DESC, entry.id DESC
          LIMIT 1
        ) AS revokedByName
      FROM managed_api_keys AS managed
      LEFT JOIN installation_members AS owner
        ON owner.installation_id = managed.installation_id
        AND owner.id = managed.principal_id
      WHERE managed.installation_id = ?
      ORDER BY managed.created_at DESC, managed.id DESC
    `).all(installationId);
    return rows.map((row) => Object.assign(
      withoutSecretDigest(parseApiKey(row)),
      listedApiKeyRowSchema.parse(row),
    ));
  }

  async touch(principalId: string, at: string): Promise<void> {
    this.#database.prepare(`
      UPDATE installation_members SET last_active_at = ?
      WHERE id = ? AND (last_active_at IS NULL OR last_active_at < ?)
    `).run(at, principalId, principalActivityThreshold(at));
  }

  async touchApiKey(keyId: string, at: string): Promise<void> {
    this.#database.prepare(`
      UPDATE managed_api_keys SET last_used_at = ?
      WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)
    `).run(at, keyId, principalActivityThreshold(at));
  }


  async revokeApiKey(
    installationId: string,
    keyId: string,
    revokedAt: string,
    attribution: ActionAttribution,
  ): Promise<ManagedApiKey> {
    this.#inTransaction(() => {
      const existing = this.#findApiKey(installationId, keyId);
      if (existing === null) {
        throw new IdentityNotFound({message: "The API key does not exist."});
      }
      if (existing.revokedAt !== null) return;
      this.#database.prepare(`
        UPDATE managed_api_keys SET revoked_at = ?
        WHERE installation_id = ? AND id = ? AND revoked_at IS NULL
      `).run(revokedAt, installationId, keyId);
      this.#insertAction(attributedInsert(attribution, {
        action: "key_revoke",
        createdAt: revokedAt,
        detail: {subjectName: existing.name},
        idempotencyKey: `key_revoke:${keyId}`,
        projectId: null,
        subjectId: keyId,
      }));
    });
    const key = await this.findApiKey(installationId, keyId);
    if (key === null) throw new Error("The revoked API key disappeared.");
    return withoutSecretDigest(key);
  }

  async rotateApiKey(
    installationId: string,
    previousKeyId: string,
    replacement: StoredManagedApiKey,
    revokedAt: string,
    attribution: ActionAttribution,
  ): Promise<ManagedApiKey> {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const result = this.#database.prepare(`
        UPDATE managed_api_keys
        SET revoked_at = ?
        WHERE installation_id = ? AND id = ? AND revoked_at IS NULL
      `).run(revokedAt, installationId, previousKeyId);
      if (result.changes !== 1) {
        const existing = this.#findApiKey(installationId, previousKeyId);
        if (existing === null) {
          throw new IdentityNotFound({message: "The API key does not exist."});
        }
        throw new IdentityConflict({
          message: "A revoked API key cannot be rotated.",
        });
      }
      this.#insertApiKey(replacement);
      this.#insertAction(attributedInsert(attribution, {
        action: "key_rotate",
        createdAt: revokedAt,
        detail: {replacedKeyId: previousKeyId, subjectName: replacement.name},
        idempotencyKey: `key_rotate:${replacement.id}`,
        projectId: null,
        subjectId: replacement.id,
      }));
      this.#database.exec("COMMIT;");
      return withoutSecretDigest(replacement);
    } catch (cause) {
      this.#database.exec("ROLLBACK;");
      throw cause;
    }
  }

  async createLoginAttempt(attempt: LoginAttempt): Promise<void> {
    // `/auth/login` is unauthenticated, so every insert clears the attempts that
    // can no longer be consumed instead of letting the table grow forever.
    this.#database.prepare(`
      DELETE FROM login_attempts WHERE expires_at <= ?
    `).run(attempt.createdAt);
    this.#database.prepare(`
      INSERT INTO login_attempts (
        state_digest, provider, code_verifier, nonce, invite_id, return_to,
        created_at, expires_at, consumed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      attempt.stateDigest,
      attempt.provider,
      attempt.codeVerifier,
      attempt.nonce,
      attempt.inviteId,
      attempt.returnTo,
      attempt.createdAt,
      attempt.expiresAt,
    );
  }

  async consumeLoginAttempt(
    stateDigest: string,
    provider: string,
    consumedAt: string,
  ): Promise<LoginAttempt> {
    this.#database.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.#database.prepare(`
        SELECT
          state_digest AS stateDigest,
          provider,
          code_verifier AS codeVerifier,
          nonce,
          invite_id AS inviteId,
          return_to AS returnTo,
          created_at AS createdAt,
          expires_at AS expiresAt
        FROM login_attempts
        WHERE
          state_digest = ? AND provider = ? AND consumed_at IS NULL AND
          expires_at > ?
      `).get(stateDigest, provider, consumedAt);
      if (row === undefined) {
        throw new LoginAttemptRejected({
          message: "The browser login attempt is invalid or no longer active.",
        });
      }
      const result = this.#database.prepare(`
        UPDATE login_attempts SET consumed_at = ?
        WHERE state_digest = ? AND consumed_at IS NULL
      `).run(consumedAt, stateDigest);
      if (result.changes !== 1) {
        throw new LoginAttemptRejected({
          message: "The browser login attempt was already used.",
        });
      }
      this.#database.exec("COMMIT;");
      return loginAttemptRowSchema.parse(row);
    } catch (cause) {
      this.#database.exec("ROLLBACK;");
      throw cause;
    }
  }

  #insertApiKey(key: StoredManagedApiKey): void {
    this.#database.prepare(`
      INSERT INTO managed_api_keys (
        id, installation_id, name, prefix, secret_digest, principal_id,
        principal_kind, capabilities_json, project_ids_json, authorized_by_principal_id,
        created_at, expires_at, revoked_at, rotated_from_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      key.id,
      key.installationId,
      key.name,
      key.prefix,
      key.secretDigest,
      key.principalId,
      key.principalKind,
      JSON.stringify(key.capabilities),
      JSON.stringify(key.projectIds),
      key.authorizedByPrincipalId,
      key.createdAt,
      key.expiresAt,
      key.revokedAt,
      key.rotatedFromId,
    );
  }

  #migrate(): void {
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS installation_members (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        email TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('administrator', 'member')),
        status TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_active_at TEXT,
        admitted_by_principal_id TEXT,
        admission_method TEXT CHECK (${admissionMethodCheckSql}),
        UNIQUE (installation_id, email)
      );

      CREATE TABLE IF NOT EXISTS external_identities (
        provider TEXT NOT NULL,
        subject TEXT NOT NULL,
        member_id TEXT NOT NULL REFERENCES installation_members(id),
        email TEXT NOT NULL,
        bound_at TEXT NOT NULL,
        PRIMARY KEY (provider, subject),
        UNIQUE (provider, member_id)
      );

      CREATE TABLE IF NOT EXISTS application_sessions (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        member_id TEXT NOT NULL REFERENCES installation_members(id),
        token_digest TEXT NOT NULL UNIQUE,
        csrf_digest TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX IF NOT EXISTS application_sessions_member_idx
        ON application_sessions(installation_id, member_id);

      CREATE TABLE IF NOT EXISTS managed_api_keys (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        name TEXT NOT NULL,
        prefix TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        principal_kind TEXT NOT NULL CHECK (principal_kind IN ('human', 'service')),
        capabilities_json TEXT NOT NULL,
        authorized_by_principal_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        rotated_from_id TEXT REFERENCES managed_api_keys(id),
        last_used_at TEXT,
        UNIQUE (installation_id, prefix)
      );

      CREATE TABLE IF NOT EXISTS login_attempts (
        state_digest TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        nonce TEXT,
        invite_id TEXT,
        return_to TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT
      );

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
        updated_by_principal_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
    `);
    this.#addLoginAttemptNonceIfMissing();
    this.#addLoginAttemptInviteIfMissing();
    this.#addAdmissionAndActivityColumnsIfMissing();
    this.#database.exec(sqliteInvitesTableSql);
    this.#database.exec(sqliteInvitesIndexSql);
    this.#widenMemberAdmissionIfNeeded();
    this.#database.exec(`PRAGMA user_version = ${requiredSqliteSchemaVersion};`);
  }

  #addLoginAttemptNonceIfMissing(): void {
    if (this.#tableColumns("login_attempts").includes("nonce")) return;
    this.#database.exec("ALTER TABLE login_attempts ADD COLUMN nonce TEXT");
  }

  #widenMemberAdmissionIfNeeded(): void {
    const tableSql = z.object({sql: z.string()}).parse(this.#database
      .prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'installation_members'")
      .get()).sql;
    if (membersAcceptInviteAdmission(tableSql)) return;
    this.#database.exec("PRAGMA foreign_keys = OFF;");
    try {
      this.#inTransaction(() => {
        for (const statement of sqliteMemberAdmissionWidenStatements) {
          this.#database.exec(statement);
        }
      });
    } finally {
      this.#database.exec("PRAGMA foreign_keys = ON;");
    }
    if (this.#database.prepare("PRAGMA foreign_key_check").all().length > 0) {
      throw new Error("SQLite member admission migration produced invalid foreign keys.");
    }
  }

  #addLoginAttemptInviteIfMissing(): void {
    if (this.#tableColumns("login_attempts").includes("invite_id")) return;
    this.#database.exec("ALTER TABLE login_attempts ADD COLUMN invite_id TEXT");
  }

  #addAdmissionAndActivityColumnsIfMissing(): void {
    const memberColumns = this.#tableColumns("installation_members");
    if (!memberColumns.includes("last_active_at")) {
      this.#database.exec("ALTER TABLE installation_members ADD COLUMN last_active_at TEXT");
    }
    if (!memberColumns.includes("admitted_by_principal_id")) {
      this.#database.exec(
        "ALTER TABLE installation_members ADD COLUMN admitted_by_principal_id TEXT",
      );
    }
    if (!memberColumns.includes("admission_method")) {
      this.#database.exec(`ALTER TABLE installation_members ADD COLUMN admission_method TEXT
        CHECK (admission_method IS NULL OR admission_method IN ('manual', 'automatic', 'owner'))`);
    }
    if (!this.#tableColumns("managed_api_keys").includes("last_used_at")) {
      this.#database.exec("ALTER TABLE managed_api_keys ADD COLUMN last_used_at TEXT");
    }
    // ADR 0033: an empty list means the key reaches every project, as before.
    if (!this.#tableColumns("managed_api_keys").includes("project_ids_json")) {
      this.#database.exec(sqliteKeyProjectScopeColumnSql);
    }
  }

  #tableColumns(
    table: "installation_members" | "login_attempts" | "managed_api_keys",
  ): readonly string[] {
    const rows = this.#database.prepare(`PRAGMA table_info(${table})`).all();
    const columns = z.array(z.object({name: z.string()})).parse(rows);
    return columns.map((column) => column.name);
  }

}

function parseApiKey(
  input: Readonly<Record<string, SQLOutputValue>>,
): StoredManagedApiKey {
  const row = apiKeyRowSchema.parse(input);
  const capabilities = z.array(principalCapabilitySchema).parse(
    JSON.parse(row.capabilitiesJson),
  );
  return {
    authorizedByPrincipalId: row.authorizedByPrincipalId,
    capabilities,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    id: row.id,
    installationId: row.installationId,
    name: row.name,
    prefix: row.prefix,
    principalId: row.principalId,
    principalKind: row.principalKind,
    projectIds: z.array(z.string()).parse(JSON.parse(row.projectIdsJson)),
    revokedAt: row.revokedAt,
    rotatedFromId: row.rotatedFromId,
    secretDigest: row.secretDigest,
  };
}

function withoutSecretDigest(key: StoredManagedApiKey): ManagedApiKey {
  const {secretDigest: _secretDigest, ...metadata} = key;
  return metadata;
}

function isSqliteConstraint(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes("constraint failed");
}
