// Field-level auth (TDD 2.2 "auth on every field"). Rather than relying on
// each resolver remembering to call requireAuth(), every field of every
// object type in the SDL — including fields served by graphql's default
// resolver — is wrapped with an auth check, except an explicit allowlist.
// Secure by default: a new field is protected unless someone opts it out.
//
// The token itself is verified once per request (context.ts); the per-field
// check is a synchronous null test on ctx.userId, so the cost is negligible.

import {
  buildASTSchema,
  defaultFieldResolver,
  isObjectType,
  parse,
  type GraphQLFieldResolver,
} from 'graphql';
import { requireAuth } from './scoping';

export const DEFAULT_PUBLIC_FIELDS: readonly string[] = [
  'Query.health',
  'Health.status',
  'Health.service',
  'Health.version',
  // Returns null when anonymous: lets the client probe session state. Its
  // User fields are still protected.
  'Query.me',
];

type AnyResolver = GraphQLFieldResolver<unknown, { userId?: string | null } | undefined>;
type ResolverInput = Record<string, unknown>;

export function applyFieldAuth(
  typeDefs: string,
  resolvers: ResolverInput,
  publicFields: readonly string[] = DEFAULT_PUBLIC_FIELDS,
): ResolverInput {
  const schema = buildASTSchema(parse(typeDefs));
  const objectTypes = Object.values(schema.getTypeMap()).filter(
    (type) => isObjectType(type) && !type.name.startsWith('__'),
  );
  const schemaFields = new Set(
    objectTypes.flatMap((type) =>
      isObjectType(type)
        ? Object.keys(type.getFields()).map((field) => `${type.name}.${field}`)
        : [],
    ),
  );

  for (const key of publicFields) {
    if (!schemaFields.has(key)) throw new Error(`Public field ${key} is not in the schema`);
  }
  const isPublic = new Set(publicFields);

  for (const type of objectTypes) {
    const provided = resolvers[type.name] as Record<string, unknown> | undefined;
    for (const field of Object.keys(provided ?? {})) {
      if (!schemaFields.has(`${type.name}.${field}`)) {
        throw new Error(`Resolver ${type.name}.${field} is not in the schema`);
      }
    }
  }

  const result: ResolverInput = { ...resolvers };
  for (const type of objectTypes) {
    if (!isObjectType(type)) continue;
    const provided = (resolvers[type.name] ?? {}) as Record<string, AnyResolver>;
    const wrapped: Record<string, AnyResolver> = { ...provided };
    for (const field of Object.keys(type.getFields())) {
      if (isPublic.has(`${type.name}.${field}`)) continue;
      const inner = provided[field] ?? (defaultFieldResolver as AnyResolver);
      wrapped[field] = (parent, args, ctx, info) => {
        requireAuth(ctx);
        return inner(parent, args, ctx, info);
      };
    }
    result[type.name] = wrapped;
  }
  return result;
}
