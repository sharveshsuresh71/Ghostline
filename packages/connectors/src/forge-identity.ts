import { ActionError, type Actor } from "@ghostline/actions";

/**
 * Forge resolvers and functions receive the invoking user's identity in the invocation context.
 * This adapter is the ONLY way the action layer obtains an actor when running inside Forge.
 *
 * STATUS: implemented against the documented shape of the Forge invocation context, with tests using
 * synthetic contexts. Not verified against the Forge runtime, which requires a deployed app.
 *
 * Request bodies, query strings and frontend state are never consulted. Any actor id supplied there is ignored.
 */
export interface ForgeInvocationContext {
  accountId?: unknown;
  cloudId?: unknown;
}

const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

export function actorFromForgeInvocation(ctx: ForgeInvocationContext | undefined): Actor {
  const accountId = ctx?.accountId;
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) {
    throw new ActionError("An authenticated Atlassian account is required", "UNAUTHENTICATED");
  }
  return { id: accountId };
}
