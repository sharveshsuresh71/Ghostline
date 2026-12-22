import type { SqlClient } from "./sql-client.js";

/** Roles are plain strings here; the actions package defines the permitted values. */
export interface MembershipRecord {
  workspaceId: string;
  userId: string;
  role: string;
  createdAt: Date;
}

export interface OAuthStateRecord {
  state: string;
  workspaceId: string;
  userId: string;
  codeVerifier: string;
  redirectUri: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface OAuthConnectionRecord {
  id: string;
  workspaceId: string;
  provider: string;
  cloudId: string;
  siteUrl: string;
  /** Encrypted by the API layer. This store never sees plaintext tokens. */
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
  accessExpiresAt: Date | null;
  scopes: string;
  connectedBy: string;
  createdAt: Date;
  updatedAt: Date;
  revokedAt: Date | null;
}

/** Public view of a connection. Token columns are deliberately absent. */
export type OAuthConnectionSummary = Omit<OAuthConnectionRecord, "accessTokenEnc" | "refreshTokenEnc">;

interface MembershipRow {
  workspace_id: string;
  user_id: string;
  role: string;
  created_at: number;
}
interface StateRow {
  state: string;
  workspace_id: string;
  user_id: string;
  code_verifier: string;
  redirect_uri: string;
  created_at: number;
  expires_at: number;
}
interface ConnectionRow {
  id: string;
  workspace_id: string;
  provider: string;
  cloud_id: string;
  site_url: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  access_expires_at: number | null;
  scopes: string;
  connected_by: string;
  created_at: number;
  updated_at: number;
  revoked_at: number | null;
}

const membershipFrom = (r: MembershipRow): MembershipRecord => ({
  workspaceId: r.workspace_id,
  userId: r.user_id,
  role: r.role,
  createdAt: new Date(Number(r.created_at)),
});

const connectionFrom = (r: ConnectionRow): OAuthConnectionRecord => ({
  id: r.id,
  workspaceId: r.workspace_id,
  provider: r.provider,
  cloudId: r.cloud_id,
  siteUrl: r.site_url,
  accessTokenEnc: r.access_token_enc,
  refreshTokenEnc: r.refresh_token_enc,
  accessExpiresAt: r.access_expires_at === null ? null : new Date(Number(r.access_expires_at)),
  scopes: r.scopes,
  connectedBy: r.connected_by,
  createdAt: new Date(Number(r.created_at)),
  updatedAt: new Date(Number(r.updated_at)),
  revokedAt: r.revoked_at === null ? null : new Date(Number(r.revoked_at)),
});

export const summarize = (c: OAuthConnectionRecord): OAuthConnectionSummary => {
  const { accessTokenEnc: _a, refreshTokenEnc: _r, ...rest } = c;
  return rest;
};

/** Memberships, OAuth state and OAuth connections. Every connection read and write is filtered by workspace. */
export class AuthStore {
  constructor(private readonly client: SqlClient) {}

  async upsertMembership(input: { workspaceId: string; userId: string; role: string; now: Date }): Promise<void> {
    await this.client.transaction(async (tx) => {
      const existing = await tx.query<MembershipRow>("SELECT * FROM memberships WHERE workspace_id = ? AND user_id = ?", [
        input.workspaceId,
        input.userId,
      ]);
      if (existing.length > 0) {
        await tx.run("UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?", [
          input.role,
          input.workspaceId,
          input.userId,
        ]);
      } else {
        await tx.run("INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)", [
          input.workspaceId,
          input.userId,
          input.role,
          input.now.getTime(),
        ]);
      }
    });
  }

  async getMembership(workspaceId: string, userId: string): Promise<MembershipRecord | null> {
    const rows = await this.client.query<MembershipRow>("SELECT * FROM memberships WHERE workspace_id = ? AND user_id = ?", [
      workspaceId,
      userId,
    ]);
    return rows[0] ? membershipFrom(rows[0]) : null;
  }

  /** Removes access immediately: the next request from this user to this workspace is refused. */
  async deleteMembership(workspaceId: string, userId: string): Promise<boolean> {
    const res = await this.client.run("DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?", [workspaceId, userId]);
    return res.changes === 1;
  }

  async listMembershipsForUser(userId: string): Promise<MembershipRecord[]> {
    const rows = await this.client.query<MembershipRow>("SELECT * FROM memberships WHERE user_id = ? ORDER BY workspace_id", [userId]);
    return rows.map(membershipFrom);
  }

  async createOAuthState(input: Omit<OAuthStateRecord, "createdAt"> & { now: Date }): Promise<void> {
    await this.client.run(
      "INSERT INTO oauth_states (state, workspace_id, user_id, code_verifier, redirect_uri, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [input.state, input.workspaceId, input.userId, input.codeVerifier, input.redirectUri, input.now.getTime(), input.expiresAt.getTime()],
    );
  }

  /**
   * Single use. The row is removed only by the delete that reports one changed row, so two concurrent
   * callbacks with the same state cannot both succeed. Expired rows are removed and reported as absent.
   */
  async consumeOAuthState(state: string, now: Date): Promise<OAuthStateRecord | null> {
    return this.client.transaction(async (tx) => {
      const rows = await tx.query<StateRow>("SELECT * FROM oauth_states WHERE state = ?", [state]);
      const row = rows[0];
      if (!row) return null;
      const removed = await tx.run("DELETE FROM oauth_states WHERE state = ?", [state]);
      if (removed.changes !== 1) return null;
      if (Number(row.expires_at) < now.getTime()) return null;
      return {
        state: row.state,
        workspaceId: row.workspace_id,
        userId: row.user_id,
        codeVerifier: row.code_verifier,
        redirectUri: row.redirect_uri,
        createdAt: new Date(Number(row.created_at)),
        expiresAt: new Date(Number(row.expires_at)),
      };
    });
  }

  async purgeExpiredOAuthStates(now: Date): Promise<number> {
    const res = await this.client.run("DELETE FROM oauth_states WHERE expires_at < ?", [now.getTime()]);
    return res.changes;
  }

  async upsertConnection(
    input: Omit<OAuthConnectionRecord, "createdAt" | "updatedAt" | "revokedAt" | "accessExpiresAt"> & {
      accessExpiresAt: Date | null;
      now: Date;
    },
  ): Promise<void> {
    await this.client.transaction(async (tx) => {
      const existing = await tx.query<ConnectionRow>(
        "SELECT * FROM oauth_connections WHERE workspace_id = ? AND provider = ? AND cloud_id = ?",
        [input.workspaceId, input.provider, input.cloudId],
      );
      const now = input.now.getTime();
      if (existing[0]) {
        await tx.run(
          "UPDATE oauth_connections SET site_url = ?, access_token_enc = ?, refresh_token_enc = ?, access_expires_at = ?, scopes = ?, connected_by = ?, updated_at = ?, revoked_at = NULL WHERE id = ? AND workspace_id = ?",
          [
            input.siteUrl,
            input.accessTokenEnc,
            input.refreshTokenEnc,
            input.accessExpiresAt?.getTime() ?? null,
            input.scopes,
            input.connectedBy,
            now,
            existing[0].id,
            input.workspaceId,
          ],
        );
      } else {
        await tx.run(
          "INSERT INTO oauth_connections (id, workspace_id, provider, cloud_id, site_url, access_token_enc, refresh_token_enc, access_expires_at, scopes, connected_by, created_at, updated_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
          [
            input.id,
            input.workspaceId,
            input.provider,
            input.cloudId,
            input.siteUrl,
            input.accessTokenEnc,
            input.refreshTokenEnc,
            input.accessExpiresAt?.getTime() ?? null,
            input.scopes,
            input.connectedBy,
            now,
            now,
          ],
        );
      }
    });
  }

  async getConnection(workspaceId: string, id: string): Promise<OAuthConnectionRecord | null> {
    const rows = await this.client.query<ConnectionRow>("SELECT * FROM oauth_connections WHERE id = ? AND workspace_id = ?", [
      id,
      workspaceId,
    ]);
    return rows[0] ? connectionFrom(rows[0]) : null;
  }

  async listConnections(workspaceId: string, provider: string): Promise<OAuthConnectionRecord[]> {
    const rows = await this.client.query<ConnectionRow>(
      "SELECT * FROM oauth_connections WHERE workspace_id = ? AND provider = ? ORDER BY cloud_id",
      [workspaceId, provider],
    );
    return rows.map(connectionFrom);
  }

  async updateConnectionTokens(input: {
    workspaceId: string;
    id: string;
    accessTokenEnc: string;
    refreshTokenEnc: string | null;
    accessExpiresAt: Date;
    now: Date;
  }): Promise<boolean> {
    const res = await this.client.run(
      "UPDATE oauth_connections SET access_token_enc = ?, refresh_token_enc = ?, access_expires_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL",
      [input.accessTokenEnc, input.refreshTokenEnc, input.accessExpiresAt.getTime(), input.now.getTime(), input.id, input.workspaceId],
    );
    return res.changes === 1;
  }

  /** Local revocation: tokens are erased and the connection is marked revoked. Remote revocation is not performed here. */
  async revokeConnection(workspaceId: string, id: string, now: Date): Promise<boolean> {
    const res = await this.client.run(
      "UPDATE oauth_connections SET access_token_enc = NULL, refresh_token_enc = NULL, access_expires_at = NULL, revoked_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL",
      [now.getTime(), now.getTime(), id, workspaceId],
    );
    return res.changes === 1;
  }
}
