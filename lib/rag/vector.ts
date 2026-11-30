/** pgvector text literal for a `$n::vector` parameter, e.g. "[0.1,0.2]". */
export function toVectorLiteral(vector: readonly number[]): string {
  return `[${vector.join(",")}]`;
}
