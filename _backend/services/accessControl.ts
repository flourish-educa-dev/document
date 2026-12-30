import type { Knex } from "knex";
import { canAccessSubApp, checkAccess, isRoleAppAccessDisabled } from "@/internals/utils/auth";
import { documentDb } from "../databases/db";

export interface DocumentAuthUser {
  id: number;
  username?: string;
  name?: string;
  user_type?: string;
  roles?: Record<string, any>;
}

export interface DocumentAccessContext {
  user: DocumentAuthUser;
  tenantId: number;
  isAdmin: boolean;
  roleCodes: string[];
  userType: string;
}

let cachedDefaultTenantId: { value: number; fetchedAt: number } | null = null;

export async function resolveTenantId(): Promise<number> {
  const now = Date.now();
  if (cachedDefaultTenantId && now - cachedDefaultTenantId.fetchedAt < 60_000) {
    return cachedDefaultTenantId.value;
  }
  try {
    const entity = await documentDb("entities")
      .whereNull("deleted_at")
      .orderBy("id", "asc")
      .first();
    const tenantId = Number(entity?.id ?? 1);
    cachedDefaultTenantId = { value: tenantId, fetchedAt: now };
    return tenantId;
  } catch {
    return 1;
  }
}

export function isDocumentGlobalAdmin(user: DocumentAuthUser | null | undefined): boolean {
  if (!user) return false;
  const roles = user.roles ?? {};
  const isMatrixAdmin =
    roles.matrix?.code === "matrix|admin" &&
    !isRoleAppAccessDisabled(roles.matrix, "matrix");
  const isDocAdmin =
    roles.document?.code === "document|admin" &&
    !isRoleAppAccessDisabled(roles.document, "document");

  return Boolean(
    user.user_type === "Admin" ||
      user.username === "admin@00000001" ||
      isMatrixAdmin ||
      isDocAdmin
  );
}

export function canAccessDocumentModule(user: DocumentAuthUser | null | undefined): boolean {
  if (!user?.id) return false;
  return canAccessSubApp("document", user as any);
}

export function canSearchDocumentsFromChatbot(user: DocumentAuthUser | null | undefined): boolean {
  if (!user?.id) return false;
  return canAccessSubApp("document", user as any) || canAccessSubApp("chatbot", user as any);
}

export function canWriteDocument(user: DocumentAuthUser | null | undefined): boolean {
  if (!user?.id) return false;
  if (isDocumentGlobalAdmin(user)) return true;
  const docRole = user.roles?.document;
  if (!docRole || isRoleAppAccessDisabled(docRole, "document")) return false;
  return Boolean(
    checkAccess(
      {
        "document@files": ["create", "update", "write"],
        "crud@all": ["write"],
      },
      docRole
    )
  );
}

export function canDeleteDocument(
  user: DocumentAuthUser | null | undefined,
  ownerId?: number
): boolean {
  if (!user?.id) return false;
  if (isDocumentGlobalAdmin(user)) return true;
  if (ownerId !== undefined && Number(ownerId) === Number(user.id)) return true;
  const docRole = user.roles?.document;
  if (!docRole || isRoleAppAccessDisabled(docRole, "document")) return false;
  return Boolean(
    checkAccess(
      {
        "document@files": ["delete"],
        "crud@all": ["delete"],
      },
      docRole
    )
  );
}

export async function buildDocumentAccessContext(
  user: DocumentAuthUser
): Promise<DocumentAccessContext> {
  const tenantId = await resolveTenantId();
  const isAdmin = isDocumentGlobalAdmin(user);
  const roles = user.roles ?? {};
  const roleCodes = Object.values(roles)
    .map((r: any) => (typeof r?.code === "string" ? r.code : ""))
    .filter(Boolean);

  return {
    user,
    tenantId,
    isAdmin,
    roleCodes,
    userType: (user.user_type || "").trim(),
  };
}

/**
 * Applies mandatory tenant + RBAC + ownership visibility filtering at SQL level.
 * Used identically across list, detail, download, FTS, vector search, hybrid search, and RAG.
 * LLM is NEVER a security layer; unauthorized rows are excluded before leaving PostgreSQL.
 */
export function applyDocumentAccessFilter(
  qb: Knex.QueryBuilder,
  ctx: DocumentAccessContext,
  tableAlias = "documents"
): Knex.QueryBuilder {
  const col = (name: string) => (tableAlias ? `${tableAlias}.${name}` : name);

  qb.where(col("tenant_id"), ctx.tenantId);

  if (ctx.isAdmin) {
    return qb;
  }

  // Non-admin visibility rules:
  // 1) Document owner
  // 2) Tenant-wide document ('tenant')
  // 3) Role-scoped ('role') matching any of user's role codes OR user_type (e.g. 'Guru', 'Siswa')
  // 4) Explicitly listed in allowed_user_ids
  const matchableRoleTokens = Array.from(
    new Set([
      ...ctx.roleCodes,
      ...(ctx.userType ? [ctx.userType, ctx.userType.toLowerCase()] : []),
    ])
  );

  qb.where(function () {
    this.where(col("owner_id"), ctx.user.id)
      .orWhere(col("visibility"), "tenant")
      .orWhereRaw(`(${col("allowed_user_ids")} @> ?::jsonb)`, [
        JSON.stringify([ctx.user.id]),
      ]);

    if (matchableRoleTokens.length > 0) {
      this.orWhere(function () {
        this.where(col("visibility"), "role").andWhere(function () {
          matchableRoleTokens.forEach((token, idx) => {
            const rawClause = `(${col("allowed_roles")} @> ?::jsonb)`;
            const param = JSON.stringify([token]);
            if (idx === 0) {
              this.whereRaw(rawClause, [param]);
            } else {
              this.orWhereRaw(rawClause, [param]);
            }
          });
        });
      });
    }
  });

  return qb;
}

export function canReadDocumentRecord(
  doc: {
    tenant_id: number;
    owner_id: number;
    visibility: string;
    allowed_roles?: string[];
    allowed_user_ids?: number[];
  },
  ctx: DocumentAccessContext
): boolean {
  if (Number(doc.tenant_id) !== ctx.tenantId) return false;
  if (ctx.isAdmin) return true;
  if (Number(doc.owner_id) === Number(ctx.user.id)) return true;
  if (doc.visibility === "tenant") return true;

  const allowedUserIds = Array.isArray(doc.allowed_user_ids)
    ? doc.allowed_user_ids.map(Number)
    : [];
  if (allowedUserIds.includes(Number(ctx.user.id))) return true;

  if (doc.visibility === "role") {
    const allowedRoles = Array.isArray(doc.allowed_roles)
      ? doc.allowed_roles
      : [];
    const userTokens = new Set([
      ...ctx.roleCodes,
      ctx.userType,
      ctx.userType.toLowerCase(),
    ]);
    if (allowedRoles.some((r) => userTokens.has(r))) return true;
  }

  return false;
}
