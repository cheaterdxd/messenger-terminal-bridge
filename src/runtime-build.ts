import generated from "../generated/runtime-build.json";
import type { RuntimeIdentity } from "./runtime-health.ts";
/** Captured when this process starts; regeneration does not change live identity. */
export const RUNTIME_BUILD = Object.freeze(generated) as RuntimeIdentity;
