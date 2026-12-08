/** StorageArtifact GraphQL node: canonical catalog id is `hash` (aliased as artifactHash). */
export function frameworksStorageArtifactCanonicalId(node: {
  id: string;
  artifactHash?: string | null;
}): string {
  const hash = node.artifactHash?.trim();
  return hash && hash.length > 0 ? hash : node.id;
}