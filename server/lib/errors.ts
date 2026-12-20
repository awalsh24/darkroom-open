// Anything can be thrown, so error handlers read it through these rather than assuming its shape.
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const errorName = (e: unknown): string => (e instanceof Error ? e.name : "");
export const errorStatus = (e: unknown): number | undefined =>
  e && typeof e === "object" && "status" in e && typeof e.status === "number" ? e.status : undefined;
