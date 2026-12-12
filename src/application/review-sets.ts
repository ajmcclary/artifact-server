import {Context, DateTime, Effect, Layer} from "effect";

import {
  ArtifactMutationConflict, ArtifactNotFound, AuthorizationDenied,
  type ArtifactRepositoryFailure, type BlobStorageFailure,
} from "../core/errors.js";
import {isDirectHumanPrincipal, type Principal} from "../core/identity.js";
import {acceptedVersionStates, type ArtifactRecord, type ArtifactVersion, type ManifestEntry} from "../core/model.js";
import {reviewDraft, type ReviewChange, type ReviewPin, type ReviewRevision} from "../core/review-sets.js";
import {previewIndexPath} from "../manifest/preview-index.js";
import {maximumPreviewIndexBytes, readPreviewIndex} from "../manifest/preview-index-reader.js";
import {maximumViewsDocumentBytes, readViewsDocument, viewsDocumentPath} from "../manifest/views-document.js";
import type {ApplicationClock} from "./application-clock.js";
import {AuthorizationService, type AuthorizationOperations, type ScopedDenial} from "./authorization.js";

type Stored<A> = Effect.Effect<A, ArtifactRepositoryFailure>;
interface Dependencies {
  readonly clock: ApplicationClock;
  readonly heads: (principalId: string) => Stored<readonly ReviewRevision[]>;
  readonly at: (id: string, revision?: number) => Stored<ReviewRevision | null>;
  readonly append: (record: ReviewRevision) => Stored<boolean>;
  readonly artifact: (source: ReviewPin) => Stored<ArtifactRecord | null>;
  readonly version: (source: ReviewPin) => Stored<ArtifactVersion | null>;
  readonly text: (entry: ManifestEntry) => Effect.Effect<string, BlobStorageFailure>;
}

type Failure = ScopedDenial | ArtifactRepositoryFailure | BlobStorageFailure | ArtifactMutationConflict;
interface Operations {
  readonly list: (principal: Principal) => Stored<readonly {id: string; title: string; revision: number; frozen: boolean}[]>;
  readonly read: (principal: Principal, id: string, revision?: number) => Effect.Effect<ReviewRevision, Failure>;
  readonly save: (principal: Principal, id: string, change: ReviewChange) => Effect.Effect<ReviewRevision, Failure>;
}
export class ReviewSetService extends Context.Service<ReviewSetService, Operations>()("artifact-server/application/ReviewSetService") {
  static readonly layer = (dependencies: Dependencies) => Layer.effect(
    ReviewSetService, AuthorizationService.use((authorization) => Effect.succeed(operations(dependencies, authorization))),
  );
}

function unavailable() {
  return new ArtifactNotFound({message: "Review or one of its sources is unavailable."});
}
function conflict() {
  return new ArtifactMutationConflict({message: "Revision changed. Reload before saving your changes."});
}
function invited(record: ReviewRevision, id: string) {
  return record.owner === id || record.draft.editors.includes(id) || (record.frozen && record.draft.readers.includes(id));
}

function operations(storage: Dependencies, authorization: AuthorizationOperations): Operations {
  const validate = Effect.fn("ReviewSetService.validate")(function*(principal: Principal, record: ReviewRevision) {
    const groups = new Map<string, ReviewPin[]>();
    for (const page of record.draft.pages) {
      for (const item of page.placements) {
        for (const pin of item.template === undefined ? [item.source] : [item.source, item.template]) {
          const key = JSON.stringify([pin.projectId, pin.artifactId, pin.versionId]);
          const group = groups.get(key);
          if (group === undefined) groups.set(key, [pin]);
          else group.push(pin);
        }
      }
    }
    if (groups.size > 100) return yield* unavailable();
    yield* Effect.forEach(groups.values(), (group) => Effect.gen(function*() {
      const first = group[0];
      if (first === undefined) return yield* unavailable();
      yield* authorization.requireArtifactRead(principal, first);
      const artifact = yield* storage.artifact(first);
      if (artifact === null || artifact.deletedAt !== null) return yield* unavailable();
      if (artifact.currentVersionId !== first.versionId) yield* authorization.requireArtifactHistory(principal, first);
      const source = yield* storage.version(first);
      if (source === null || !acceptedVersionStates.includes(source.version.state)) return yield* unavailable();
      const entries = source.manifest.entries;
      const byPath = new Map(entries.map((entry) => [entry.path, entry]));
      const index = byPath.get(previewIndexPath);
      const views = byPath.get(viewsDocumentPath);
      const gallery = index !== undefined && index.size <= maximumPreviewIndexBytes && group.some((pin) => pin.itemId !== undefined)
        ? readPreviewIndex(yield* storage.text(index), entries) : null;
      const scenarios = views !== undefined && views.size <= maximumViewsDocumentBytes && group.some((pin) => pin.scenarioId !== undefined)
        ? readViewsDocument(yield* storage.text(views), entries) : null;
      for (const pin of group) {
        if (!byPath.has(pin.path)) return yield* unavailable();
        if (pin.itemId !== undefined && (gallery?.status !== "ready" ||
          !gallery.items.some((item) => item.path === pin.path && item.id === pin.itemId))) return yield* unavailable();
        if (pin.scenarioId !== undefined && (scenarios?.status !== "valid" || !scenarios.views.some((view) =>
          view.path === pin.path && view.scenarios.some((scenario) => scenario.scenarioId === pin.scenarioId)))) return yield* unavailable();
      }
      return true;
    }), {concurrency: 4, discard: true});
    return true;
  });

  const read = Effect.fn("ReviewSetService.read")(function*(principal: Principal, id: string, revision?: number) {
    const head = yield* storage.at(id);
    if (head === null || principal.kind === "guest") return yield* unavailable();
    const actor = principal.authorizedByPrincipalId ?? principal.id;
    // A reader can open a published revision while the editor works on the next one.
    if (actor !== head.owner && !head.draft.editors.includes(actor) && !head.draft.readers.includes(actor)) return yield* unavailable();
    const record = revision === undefined ? head : yield* storage.at(id, revision);
    if (record === null || !invited(record, actor)) return yield* unavailable();
    yield* validate(principal, record);
    return record;
  });

  const list = Effect.fn("ReviewSetService.list")(function*(principal: Principal) {
    if (principal.kind === "guest") return [];
    const actor = principal.authorizedByPrincipalId ?? principal.id;
    const heads = yield* storage.heads(actor);
    const results = yield* Effect.forEach(heads.filter((head) => invited(head, actor)), (head) =>
      validate(principal, head).pipe(
        Effect.as({id: head.id, title: head.draft.title, revision: head.revision, frozen: head.frozen}),
        Effect.orElseSucceed(() => null),
      ), {concurrency: 2});
    return results.filter((item) => item !== null);
  });

  const save = Effect.fn("ReviewSetService.save")(function*(principal: Principal, id: string, change: ReviewChange) {
    if (!isDirectHumanPrincipal(principal)) return yield* new AuthorizationDenied({message: "Sign in to edit a review."});
    const head = yield* storage.at(id);
    const owner = head?.owner ?? principal.id;
    if (principal.id !== owner && (!head?.draft.editors.includes(principal.id) || change.freeze ||
      JSON.stringify([head.draft.editors, head.draft.readers]) !== JSON.stringify([change.draft.editors, change.draft.readers]))) {
      return yield* unavailable();
    }
    const revision = change.expectedRevision + 1;
    const replay = Effect.fnUntraced(function*() {
      const prior = yield* storage.at(id, revision);
      if (prior === null || prior.requestId !== change.requestId || prior.author !== principal.id ||
        prior.frozen !== change.freeze || JSON.stringify(prior.draft) !== JSON.stringify(reviewDraft.parse(change.draft))) return yield* conflict();
      yield* validate(principal, prior);
      return prior;
    });
    if ((head?.revision ?? 0) !== change.expectedRevision) return yield* replay();
    if (head !== null) yield* validate(principal, head);
    const record = {
      id, owner, author: principal.id, requestId: change.requestId, revision, frozen: change.freeze,
      draft: change.draft, createdAt: DateTime.formatIso(yield* storage.clock.now),
    };
    yield* validate(principal, record);
    if (!(yield* storage.append(record))) return yield* replay();
    return record;
  });
  return {list, read, save};
}
