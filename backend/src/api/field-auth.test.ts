import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ApolloServer } from '@apollo/server';
import {
  GraphQLScalarType,
  buildASTSchema,
  isObjectType,
  parse,
  type GraphQLResolveInfo,
} from 'graphql';
import { DEFAULT_PUBLIC_FIELDS, applyFieldAuth } from './field-auth';
import { resolvers } from './resolvers';
import { ErrorCode } from './errors';

type Ctx = { userId: string | null };
type Resolver = (parent: unknown, args: unknown, ctx: Ctx, info: GraphQLResolveInfo) => unknown;
type ResolverMap = Record<string, Record<string, unknown>>;

const typeDefs = /* GraphQL */ `
  type Query {
    ping: String!
    viewer: Profile
    secret: String!
    leakyPublic: Profile
  }
  type Mutation {
    rename(name: String!): Profile!
  }
  type Profile {
    name: String!
    friend: Profile
  }
`;

const baseResolvers = {
  Query: {
    ping: () => 'pong',
    viewer: (_p: unknown, _a: unknown, ctx: Ctx) => (ctx.userId ? { name: 'me' } : null),
    secret: () => 'classified',
    leakyPublic: () => ({ name: 'someone else', friend: { name: 'nested' } }),
  },
  Mutation: { rename: (_p: unknown, args: { name: string }) => ({ name: args.name }) },
  Profile: { friend: (parent: { friend?: unknown }) => parent.friend ?? null },
};

const publicFields = ['Query.ping', 'Query.viewer', 'Query.leakyPublic'];

async function run(query: string, userId: string | null, variables?: Record<string, unknown>) {
  const server = new ApolloServer<Ctx>({
    typeDefs,
    resolvers: applyFieldAuth(typeDefs, baseResolvers, publicFields) as never,
  });
  const response = await server.executeOperation(
    { query, variables },
    { contextValue: { userId } },
  );
  if (response.body.kind !== 'single') throw new Error('expected single result');
  return response.body.singleResult;
}

const codes = (result: { errors?: ReadonlyArray<{ extensions?: Record<string, unknown> }> }) =>
  (result.errors ?? []).map((e) => e.extensions?.code);

describe('applyFieldAuth (execution)', () => {
  it('serves public root fields to anonymous callers', async () => {
    const result = await run('{ ping viewer { name } }', null);
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ ping: 'pong', viewer: null });
  });

  it('rejects protected root fields for anonymous callers', async () => {
    const result = await run('{ secret }', null);
    expect(codes(result)).toEqual([ErrorCode.UNAUTHENTICATED]);
    expect(result.data).toBeNull();
  });

  it('rejects mutations for anonymous callers', async () => {
    const result = await run('mutation { rename(name: "x") { name } }', null);
    expect(codes(result)).toEqual([ErrorCode.UNAUTHENTICATED]);
  });

  it('protects default-resolved fields: a public root cannot leak a protected type', async () => {
    const result = await run('{ leakyPublic { name friend { name } } }', null);
    expect(codes(result)).toContain(ErrorCode.UNAUTHENTICATED);
    expect(JSON.stringify(result.data)).not.toContain('someone else');
    expect(JSON.stringify(result.data)).not.toContain('nested');
  });

  it('lets authenticated callers resolve everything, including nested and default fields', async () => {
    const result = await run(
      '{ ping secret viewer { name } leakyPublic { name friend { name } } }',
      'user-1',
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      ping: 'pong',
      secret: 'classified',
      viewer: { name: 'me' },
      leakyPublic: { name: 'someone else', friend: { name: 'nested' } },
    });
  });

  it('passes variables through to wrapped resolvers', async () => {
    const result = await run('mutation($n: String!) { rename(name: $n) { name } }', 'user-1', {
      n: 'Zed',
    });
    expect(result.data).toEqual({ rename: { name: 'Zed' } });
  });

  it('isolates errors per field: public siblings still resolve', async () => {
    const result = await run('{ ping secret }', null);
    expect(result.data).toBeNull();
    expect(codes(result)).toEqual([ErrorCode.UNAUTHENTICATED]);
    const partial = await run('{ ping viewer { name } }', null);
    expect(partial.data).toEqual({ ping: 'pong', viewer: null });
  });
});

describe('applyFieldAuth (construction)', () => {
  it('passes (parent, args, ctx, info) through unchanged and returns the inner result', () => {
    const inner = vi.fn(() => 'value');
    const wrapped = applyFieldAuth(
      typeDefs,
      { Query: { secret: inner } },
      publicFields,
    ) as ResolverMap;
    const ctx = { userId: 'u' };
    const info = {} as GraphQLResolveInfo;
    expect((wrapped.Query.secret as Resolver)('parent', { a: 1 }, ctx, info)).toBe('value');
    expect(inner).toHaveBeenCalledWith('parent', { a: 1 }, ctx, info);
  });

  it('does not invoke the inner resolver when unauthenticated', () => {
    const inner = vi.fn();
    const wrapped = applyFieldAuth(
      typeDefs,
      { Query: { secret: inner } },
      publicFields,
    ) as ResolverMap;
    expect(() =>
      (wrapped.Query.secret as Resolver)(null, {}, { userId: null }, {} as GraphQLResolveInfo),
    ).toThrow();
    expect(inner).not.toHaveBeenCalled();
  });

  it('treats a missing context as unauthenticated', () => {
    const wrapped = applyFieldAuth(typeDefs, baseResolvers, publicFields) as ResolverMap;
    expect(() =>
      (wrapped.Query.secret as Resolver)(
        null,
        {},
        undefined as unknown as Ctx,
        {} as GraphQLResolveInfo,
      ),
    ).toThrow();
  });

  it('fails fast on a public-field allowlist entry that is not in the schema (typo guard)', () => {
    expect(() => applyFieldAuth(typeDefs, baseResolvers, ['Query.pnig'])).toThrow(/Query\.pnig/);
  });

  it('fails fast on resolvers for fields that are not in the schema', () => {
    expect(() => applyFieldAuth(typeDefs, { Query: { ghost: () => 1 } }, [])).toThrow(
      /Query\.ghost/,
    );
  });

  it('passes scalar resolvers through untouched', () => {
    const scalar = new GraphQLScalarType({ name: 'When' });
    const sdl = `scalar When\ntype Query { at: When }`;
    const wrapped = applyFieldAuth(sdl, { When: scalar }, []) as Record<string, unknown>;
    expect(wrapped.When).toBe(scalar);
  });

  it('does not mutate the input resolver map', () => {
    const original = baseResolvers.Query.secret;
    applyFieldAuth(typeDefs, baseResolvers, publicFields);
    expect(baseResolvers.Query.secret).toBe(original);
  });
});

describe('applyFieldAuth over the real LeagueLens schema', () => {
  const realTypeDefs = readFileSync(join(__dirname, 'schema.graphql'), 'utf-8');
  const wrapped = applyFieldAuth(realTypeDefs, resolvers, DEFAULT_PUBLIC_FIELDS) as ResolverMap;
  const schema = buildASTSchema(parse(realTypeDefs));
  const allFields = Object.values(schema.getTypeMap())
    .filter((t) => isObjectType(t) && !t.name.startsWith('__'))
    .flatMap((t) =>
      Object.keys((t as ReturnType<typeof schema.getQueryType> & object).getFields()).map(
        (f) => `${t.name}.${f}`,
      ),
    );

  it('keeps the public surface minimal: health and me only', () => {
    expect([...DEFAULT_PUBLIC_FIELDS].sort()).toEqual(
      ['Health.service', 'Health.status', 'Health.version', 'Query.health', 'Query.me'].sort(),
    );
  });

  it('guards every non-public field in the schema (secure by default)', () => {
    const protectedFields = allFields.filter((f) => !DEFAULT_PUBLIC_FIELDS.includes(f));
    expect(protectedFields.length).toBeGreaterThan(50);
    const prismaSpy = new Proxy(
      {},
      {
        get: () => {
          throw new Error('touched the database');
        },
      },
    );
    for (const key of protectedFields) {
      const [type, field] = key.split('.');
      const resolver = wrapped[type]?.[field] as Resolver | undefined;
      expect(resolver, key).toBeTypeOf('function');
      let caught: unknown;
      try {
        resolver!({}, {}, { userId: null, prisma: prismaSpy } as Ctx, {} as GraphQLResolveInfo);
      } catch (error) {
        caught = error;
      }
      expect((caught as { extensions?: { code?: string } })?.extensions?.code, key).toBe(
        ErrorCode.UNAUTHENTICATED,
      );
    }
  });

  it('returns null for me when anonymous', async () => {
    const me = wrapped.Query.me as Resolver;
    await expect(me(null, {}, { userId: null }, {} as GraphQLResolveInfo)).resolves.toBeNull();
  });
});
