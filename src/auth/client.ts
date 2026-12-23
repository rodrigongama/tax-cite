import { ForbiddenException } from '@nestjs/common';
import {
  ANONYMOUS_SCOPES,
  SCOPES,
  type Scope,
} from '../tools/tool-definitions.js';

/** Who calls: the owner of an API key. A caller without a key is `null`. */
export interface Client {
  keyId: string;
  name: string;
  scopes: Scope[];
  /** Who agreed that the client's documents go to the model provider, and when. */
  consentBy: string | null;
  consentAt: Date | null;
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: Client;
  }
}

export const scopesOf = (client: Client | null): readonly Scope[] =>
  client ? client.scopes : ANONYMOUS_SCOPES;

/** Throws 403 when the caller lacks the scope; a caller without a key is told to get one. */
export function requireScope(client: Client | null, scope: Scope): void {
  if (scopesOf(client).includes(scope)) return;
  throw new ForbiddenException(
    client
      ? `This API key does not have the "${scope}" scope.`
      : `This needs an API key with the "${scope}" scope.`,
  );
}

/** Uploading documents needs the scope and a recorded consent. */
export function requireUploadConsent(client: Client | null): Client {
  requireScope(client, 'documents:upload');
  if (!client?.consentAt) {
    throw new ForbiddenException(
      'This API key has no recorded consent to send documents to the model provider.',
    );
  }
  return client;
}

export function parseScopes(list: string): Scope[] {
  const scopes = list
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of scopes) {
    if (!(SCOPES as readonly string[]).includes(s)) {
      throw new Error(`Unknown scope "${s}". Scopes: ${SCOPES.join(', ')}`);
    }
  }
  return scopes as Scope[];
}
