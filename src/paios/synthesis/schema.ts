/**
 * The JSON Schema subset that structured output uses: one flat object whose
 * fields each take one word of a closed list, or a short text when they have no
 * list, and no other fields. The length of a text is not in the schema, as not
 * every provider accepts a limit there; it is checked here.
 */
export interface ObjectSchema {
  type: "object";
  properties: Readonly<
    Record<string, { type: "string"; enum?: readonly string[] }>
  >;
  required: readonly string[];
  additionalProperties: false;
}

const maxTextLength = 1_000;

/** Whether a model's output fits; the model is never trusted to have obeyed. */
export function matchesSchema(
  value: unknown,
  schema: ObjectSchema,
): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const fields = new Map(Object.entries(value));
  const known = new Map(Object.entries(schema.properties));
  return (
    schema.required.every((name) => fields.has(name)) &&
    [...fields].every(([name, word]) => {
      const field = known.get(name);
      return (
        typeof word === "string" &&
        field !== undefined &&
        (field.enum?.includes(word) ?? word.length <= maxTextLength)
      );
    })
  );
}
