import assert from "node:assert/strict";
import test from "node:test";
import { creationOriginForCaller, creationOriginOf, ownedCreationParent, creationFieldsForViewer } from "./session-creation.js";
import { sessionHandoffInput } from "../terminal/session-handoff.js";
import { sessionForkInput } from "../terminal/session-fork.js";
import { nodeSessionStateInput } from "../terminal/node-session-state.js";
import { rowToState } from "./session-state.js";
import type { SessionInfo } from "../terminal/catalog.js";

test("unknown legacy callers remain unchanged; unknown purposes default to auxiliary", () => {
  for (const caller of [undefined, {}, { userId: "alice" }, { userId: "", tokenSource: "db" }]) assert.equal(creationOriginForCaller(caller, undefined), undefined);
  for (const purpose of [undefined, null, "", "human", {}, " work "]) assert.equal(creationOriginForCaller({ userId: "alice", tokenSource: "db" }, purpose)?.purpose, "auxiliary");
});

test("parent ownership and absent/malformed origins do not leak or invent provenance", () => {
  assert.equal(ownedCreationParent("alice", undefined), null);
  assert.equal(ownedCreationParent("alice", { id: "box-bob-12345678", owner: "bob" }), null);
  assert.equal(ownedCreationParent("alice", { id: "box-alice-12345678", owner: "alice" }), "box-alice-12345678");
  for (const value of [undefined, null, {}, { actor: "human", purpose: "auxiliary" }, { actor: "agent", purpose: "invalid" }]) assert.equal(creationOriginOf(value), undefined);
});

test("origin and kind survive stored rows, remote creation, and handoff", () => {
  const origin = { actor: "agent" as const, purpose: "auxiliary" as const, parentSession: "box-alice-12345678" };
  const st = rowToState({ id: "box-alice-abcdef12", owner: "alice", kind: "auxiliary", harness: "shell", creation_origin: origin });
  const input = sessionHandoffInput(st, "codex", {}, "");
  assert.equal(input.kind, "auxiliary");
  assert.deepEqual(input.creationOrigin, origin);
  assert.deepEqual(sessionForkInput(st, "conversation", "alice").creationOrigin, origin);
  assert.equal(sessionForkInput(st, "conversation", "bob").creationOrigin, undefined);
  const remote = nodeSessionStateInput({ id: st.id, harness: "shell", dir: "/work", created: 1 } as SessionInfo, "mac", input, "alice");
  assert.equal(remote.kind, "auxiliary");
  assert.deepEqual(remote.creation_origin, origin);
  assert.deepEqual(creationFieldsForViewer(st, "alice").creationOrigin, origin);
  assert.equal(creationFieldsForViewer(st, "bob").creationOrigin, undefined);
  assert.equal(creationFieldsForViewer(st, "bob").kind, "auxiliary");
});
