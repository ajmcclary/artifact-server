/** Maximum number of files declared by one staged publication. */
export const maximumDeclaredFiles = 10_000;

/**
 * Maximum array elements and object members, combined, in one MCP tool call.
 * A full upload plan is the largest input any tool accepts: each declared file
 * counts once as an element and once for each of its four fields. The rest is
 * room for the plan's own fields. Checked before the input is validated, so a
 * small request cannot expand into an unbounded validation.
 */
export const maximumMcpToolInputElements = maximumDeclaredFiles * 5 + 1_000;

/** Maximum JSON bytes accepted for a file-upload plan or MCP request. */
export const maximumUploadPlanRequestBytes = 16 * 1_024 * 1_024;

/** Maximum serialized bytes accepted for one batched staged-upload frame. */
export const maximumBatchRequestBytes = 8 * 1_024 * 1_024;

/** Maximum number of parts accepted in one batched staged-upload frame. */
export const maximumBatchParts = 256;

/**
 * Longest one staged file or batch write may stream before the server stops
 * it. An upload stays open for an hour, but one write must not hold a
 * connection that long. The HTTP servers derive their own request deadline
 * from this value so Node never cuts a write the application still allows.
 */
export const stagedWriteDeadlineMilliseconds = 10 * 60 * 1_000;

/** Maximum characters accepted in one comment thread or reply body. */
export const maximumCommentBodyCharacters = 8_192;

/** Maximum serialized JSON bytes accepted for one comment anchor. */
export const maximumCommentAnchorBytes = 16_384;

/** Maximum comment threads returned by one bounded page. */
export const maximumCommentPageSize = 100;

/** Maximum comment threads carried by one agent dispatch bundle. */
export const maximumDispatchBundleSize = 100;

/** Maximum characters accepted in one dispatch bundle note. */
export const maximumDispatchNoteCharacters = 2_000;

/** Maximum characters accepted in one dispatch failure reason. */
export const maximumDispatchFailureReasonCharacters = 500;

/** Maximum characters accepted for a registered agent's connection key. */
export const maximumAgentConnectionKeyCharacters = 200;

/** Maximum characters accepted for a registered agent's display name. */
export const maximumAgentDisplayNameCharacters = 120;

/** Maximum characters accepted for a registered agent's working directory. */
export const maximumAgentWorkingDirectoryCharacters = 1_024;

/** Milliseconds one dispatch claim lease holds before lazy reclaim to queued. */
export const agentDispatchLeaseMilliseconds = 5 * 60 * 1_000;

/** Heartbeat staleness after which a queued dispatch fails agent_unavailable. */
export const agentUnavailableStalenessMilliseconds = 15 * 60 * 1_000;

/** Window within which a registered agent's claim polling counts as connected. */
export const agentConnectedWindowMilliseconds = 90 * 1_000;

/** Beacon freshness window; a staler beacon decays to the derived state. */
export const agentActivityBeaconTtlMilliseconds = 60 * 1_000;

/** Retention for registered-agent rows whose claim polling stopped. */
export const registeredAgentRetentionMilliseconds = 7 * 24 * 60 * 60 * 1_000;

/** Activity entries returned when a caller does not ask for a page size. */
export const defaultActivityPageSize = 30;

/** Maximum activity entries returned by one bounded page. */
export const maximumActivityPageSize = 100;

/** Maximum characters accepted in one activity search. */
export const maximumActivitySearchCharacters = 100;

/** Maximum project filters accepted by one activity read. */
export const maximumActivityProjectFilters = 50;

/** Maximum people filters accepted by one activity read. */
export const maximumActivityPersonFilters = 50;
