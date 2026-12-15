/**
 * The exact shape inside a body, for callers that must have one.
 *
 * Mostly the tests: several of them ask OpenCascade's own questions — is this
 * face valid, is this wire closed — which have no meaning for a mesh. Rather
 * than each of them narrowing by hand, they say what they need and get a clear
 * error if a mesh turns up where exact geometry was expected.
 */
import type { Shape3D } from "replicad";
import type { Body } from "./body";

export function exactOf(body: Body): Shape3D {
  if (body.kind !== "exact") {
    throw new Error("Expected exact geometry here, and this part is a mesh.");
  }
  return body.shape;
}
