import {useEffect, useState} from "react";

import {api, type ArtifactVersion} from "@/api/client";

import {layoutPath, maximumLayoutBytes, readLayout, type LayoutDocument} from "./imported-layout.ts";
import type {PreviewIndexState} from "./use-preview-index.ts";

type LayoutState = {readonly status: "absent" | "loading" | "invalid"}
  | {readonly status: "ready"; readonly document: LayoutDocument};

export function useImportedLayout(
  projectId: string,
  artifactId: string | null,
  version: ArtifactVersion | null,
  index: PreviewIndexState,
): LayoutState {
  const entry = version?.manifest.entries.find((item) => item.path === layoutPath);
  const versionId = version?.version.id;
  const key = JSON.stringify([projectId, artifactId, versionId]);
  const [loaded, setLoaded] = useState<{readonly key: string; readonly result: LayoutState} | null>(null);
  const items = index.status === "ready" ? index.items : null;
  useEffect(() => {
    if (items === null || entry === undefined || versionId === undefined || artifactId === null || entry.size > maximumLayoutBytes) return undefined;
    let active = true;
    const invalid = (): void => {
      if (active) setLoaded({key, result: {status: "invalid"}});
    };
    void (async () => {
      try {
        const text = await api.versionFile(projectId, artifactId, versionId, layoutPath);
        if (!active) return;
        const document = readLayout(text, new Set(items.map((item) => item.path)));
        if (document === null) invalid();
        else setLoaded({key, result: {document, status: "ready"}});
      } catch {
        invalid();
      }
    })();
    return () => { active = false; };
  }, [projectId, artifactId, versionId, items, key, entry?.size]);
  if (entry === undefined || items === null || artifactId === null) return {status: "absent"};
  if (entry.size > maximumLayoutBytes) return {status: "invalid"};
  return loaded?.key === key ? loaded.result : {status: "loading"};
}
