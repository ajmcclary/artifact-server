import type {ActionAttribution} from "./action-attribution.js";
import type {InvitationRepository} from "./invitation-ports.js";
import type {PrincipalActivityRecorder} from "./ports.js";
import type {
  ApplicationSession,
  InstallationMember,
  ListedApiKey,
  ListedMember,
  LoginAttempt,
  ManagedApiKey,
  StoredManagedApiKey,
} from "./installation-identity.js";

/** How a member entered the installation (spec §3 "Admitted by"). */
export const memberAdmissions = {
  automatic: "automatic",
  invite: "invite",
  manual: "manual",
  owner: "owner",
} as const;

/** One recorded admission path. */
export type MemberAdmission = (typeof memberAdmissions)[keyof typeof memberAdmissions];

/** Values persisted when admitting one installation member. */
export interface AdmitMemberRecord {
  readonly admittedHow: MemberAdmission;
  /** The administrator for manual admission; system attribution otherwise. */
  readonly attribution: ActionAttribution;
  readonly createdAt: string;
  readonly displayName: string;
  readonly email: string;
  readonly id: string;
  readonly installationId: string;
  readonly role: InstallationMember["role"];
}

/** Values persisted when binding one external identity to a member. */
export interface BindExternalIdentityRecord {
  readonly boundAt: string;
  readonly email: string;
  readonly memberId: string;
  readonly provider: string;
  readonly subject: string;
}

/** Values persisted when creating one browser application session. */
export interface CreateApplicationSessionRecord {
  readonly createdAt: string;
  readonly csrfDigest: string;
  readonly expiresAt: string;
  readonly id: string;
  readonly installationId: string;
  readonly memberId: string;
  readonly tokenDigest: string;
}

/** Persistent identity operations required by the Node application composition. */
export interface IdentityRepository extends PrincipalActivityRecorder, InvitationRepository {
  admitMember(command: AdmitMemberRecord): Promise<InstallationMember>;
  bindExternalIdentity(command: BindExternalIdentityRecord): Promise<void>;
  consumeLoginAttempt(
    stateDigest: string,
    provider: string,
    consumedAt: string,
  ): Promise<LoginAttempt>;
  createApiKey(key: StoredManagedApiKey, attribution: ActionAttribution): Promise<ManagedApiKey>;
  createApplicationSession(
    command: CreateApplicationSessionRecord,
  ): Promise<ApplicationSession>;
  createLoginAttempt(attempt: LoginAttempt): Promise<void>;
  deactivateMember(
    installationId: string,
    memberId: string,
    updatedAt: string,
    attribution: ActionAttribution,
  ): Promise<InstallationMember>;
  reactivateMember(
    installationId: string,
    memberId: string,
    updatedAt: string,
    attribution: ActionAttribution,
  ): Promise<InstallationMember>;
  findActiveMemberByEmail(
    installationId: string,
    email: string,
  ): Promise<InstallationMember | null>;
  findActiveMemberByExternalIdentity(
    installationId: string,
    provider: string,
    subject: string,
  ): Promise<InstallationMember | null>;
  findApiKey(
    installationId: string,
    keyId: string,
  ): Promise<StoredManagedApiKey | null>;
  findApplicationSession(
    installationId: string,
    tokenDigest: string,
    requestTime: string,
  ): Promise<ApplicationSession | null>;
  findMember(
    installationId: string,
    memberId: string,
  ): Promise<InstallationMember | null>;
  hasMembers(installationId: string): Promise<boolean>;
  listApiKeys(installationId: string): Promise<readonly ListedApiKey[]>;
  listMembers(installationId: string): Promise<readonly ListedMember[]>;
  revokeApiKey(
    installationId: string,
    keyId: string,
    revokedAt: string,
    attribution: ActionAttribution,
  ): Promise<ManagedApiKey>;
  revokeApplicationSession(
    installationId: string,
    tokenDigest: string,
    revokedAt: string,
  ): Promise<void>;
  rotateApiKey(
    installationId: string,
    previousKeyId: string,
    replacement: StoredManagedApiKey,
    revokedAt: string,
    attribution: ActionAttribution,
  ): Promise<ManagedApiKey>;
}

/** Atomic first-key operation required by private-team composition roots. */
export interface BootstrapManagedApiKeyRepository extends IdentityRepository {
  /** Return the same key, or create it only while the installation has no identity state. */
  initializeBootstrapApiKey(
    key: StoredManagedApiKey,
  ): Promise<StoredManagedApiKey>;
}
