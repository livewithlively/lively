// Creation actor and work purpose are separate from the execution harness (#6408).
// Authentication decides the actor; body.kind and an unverified parent never do.
export interface SessionCreationOrigin {
  actor: "agent";
  purpose: "auxiliary" | "work";
  parentSession: string | null;
}

export function creationOriginForCaller(
  caller: { userId?: string; tokenSource?: string } | undefined,
  purpose: unknown,
): SessionCreationOrigin | undefined {
  if (!caller?.userId || !["db", "static", "surface"].includes(caller.tokenSource ?? "")) return undefined;
  return { actor: "agent", purpose: purpose === "work" ? "work" : "auxiliary", parentSession: null };
}

export function creationOriginOf(value: unknown): SessionCreationOrigin | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  if (v.actor !== "agent" || (v.purpose !== "auxiliary" && v.purpose !== "work")) return undefined;
  return { actor: "agent", purpose: v.purpose, parentSession: typeof v.parentSession === "string" ? v.parentSession : null };
}

// A header is only a hint. Never retain another member's session as the parent.
export function ownedCreationParent(owner: string, candidate: { id: string; owner: string } | undefined): string | null {
  return owner && candidate?.owner === owner ? candidate.id : null;
}

/** Only the owner receives parent coordinates. Kind is safe for every visible row. */
export function creationFieldsForViewer(state: { owner: string; kind?: string | null; creation_origin?: SessionCreationOrigin }, viewer: string) {
  return {
    kind: state.kind || "human",
    ...(state.owner === viewer && state.creation_origin ? { creationOrigin: state.creation_origin } : {}),
  };
}
