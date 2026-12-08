import { isPlatformAdminEmail } from "../../shared/auth/platform-admin";
import { UserRepository } from "./user.repository";
import { AppError } from "../../core/errors/AppError";
import { ErrorCodes } from "../../core/errors/errorCodes";
import { mapUserToDTO } from "./user.dto";
import { AuthRepository } from "../auth/auth.repository";
import { withTransaction } from "../../core/db/transaction";
import bcrypt from "bcryptjs";
import { Op } from "sequelize";
import {
  canAssignSuperRoles,
  canManageUsers,
  hasGlobalOfficeScope,
  isAdminRole,
  isHostRole,
  isReceptionRole,
  isSuperRole,
  normalizeRoles,
  validateRoleScopeCombination,
} from "../../shared/auth/roles";
import {
  Service,
  ServiceHost,
} from "../../infrastructure/database/models";
import { hashUnusablePassword } from "../../shared/auth/provisioning";
import { assertSeatAvailable } from "../license/license.seats";
import { revokeUserSessions } from "../../shared/services/session-revocation.service";
import { setSsoGrantedRoles } from "../auth/sso-roles-client";
import { logAudit } from "../../shared/services/audit.service";
import { bulkImportRefusal, planBulkImport } from "./user.bulk-import";

type UserActor = { id: number; roles?: string[]; office_id?: number };

/**
 * Who may hand out `super_admin` / `super_reception` / `super_host`.
 *
 * `roles.ts` has always exported `canAssignSuperRoles` and
 * `validateRoleScopeCombination` for exactly this, and until now neither was
 * called from anywhere in the codebase — a full-repo grep found zero call
 * sites outside their own definitions. The consequence was not theoretical:
 * `requireRole(['admin'])` expands to `['admin','super_admin']`, so an
 * ordinary office-scoped admin reached `POST /api/v1/users`, and
 * `createUserSchema` accepts an arbitrary `roles: string[]`. Any office admin
 * could create themselves a platform-wide `super_admin` account, or promote
 * their own account through `POST /users/:id/roles` — `assertActorCanAccessUser`
 * only compares the *target's* office to the actor's, which passes trivially
 * when the target is the actor.
 *
 * Two separate rules, both enforced here:
 *   1. Only an existing `super_admin` may grant any super role. Not "an admin",
 *      not "a super_reception" — the one role that already has platform-wide
 *      authority.
 *   2. Super roles and office-scoped staff roles cannot be mixed on one
 *      account. A user is either global or bound to an office; the office
 *      filters throughout this codebase branch on exactly that, and an account
 *      holding both is a state no query is written for.
 */
function assertActorMayAssignRoles(
  actor: UserActor | undefined,
  normalizedRoles: string[],
): void {
  const scopeProblem = validateRoleScopeCombination(normalizedRoles);
  if (scopeProblem) {
    throw new AppError(scopeProblem, ErrorCodes.INVALID_INPUT, 400);
  }

  // An absent actor fails closed. updateUser's signature allows `undefined`,
  // and "we could not identify who asked" is not a reason to grant the most
  // powerful role in the system.
  const requestsSuper = normalizedRoles.some(isSuperRole);
  if (requestsSuper && !canAssignSuperRoles(actor?.roles ?? [])) {
    throw new AppError(
      "Only a super_admin can grant platform-wide super roles.",
      ErrorCodes.AUTH_FORBIDDEN,
      403,
    );
  }
}

/**
 * What an audit row may say about an account. Deliberately an allowlist, not
 * the whole DTO or model: no password, password hash, one-time code, token or
 * government id ever reaches audit_logs.metadata.
 */
function userAuditSnapshot(dto: ReturnType<typeof mapUserToDTO>) {
  return {
    full_name: dto.full_name,
    email: dto.email,
    phone: dto.phone ?? null,
    office_id: dto.office_id ?? null,
    department_id: dto.department_id ?? null,
    status: dto.status,
    roles: [...dto.roles],
  };
}

function pickFields<T extends Record<string, unknown>>(
  source: T,
  keys: (keyof T)[],
): Partial<T> {
  const out: Partial<T> = {};
  for (const key of keys) out[key] = source[key];
  return out;
}

export class UserService {
  private repository: UserRepository;
  private authRepository: AuthRepository;

  constructor() {
    this.repository = new UserRepository();
    this.authRepository = new AuthRepository();
  }

  private isUserRemoved(user: any) {
    return user?.status === "INACTIVE" || Boolean(user?.deleted_at);
  }

  public async getUser(id: number, actor?: UserActor) {
    const user = await this.repository.findById(id);
    if (!user || this.isUserRemoved(user)) {
      throw new AppError(
        "User not found or deleted",
        ErrorCodes.SYSTEM_NOT_FOUND,
        404,
      );
    }
    const dto = mapUserToDTO(user);
    this.assertActorCanAccessUser(actor, dto);
    return dto;
  }

  public async listUsers(
    actor: UserActor,
    page: number,
    limit: number,
    archived: boolean = false,
    search?: string,
    sortBy: string = "created_at",
    sortOrder: string = "DESC",
  ) {
    const offset = (page - 1) * limit;
    const filter: Record<string, any> = {};
    const scopedOfficeId = this.getActorManagedOfficeId(actor);

    if (scopedOfficeId !== undefined) {
      filter.office_id = scopedOfficeId;
    }

    let rows: any[];
    let count: number;

    if (archived) {
      filter.deleted_at = { [Op.ne]: null };
      const result = await this.repository.findAllWithDeleted(
        filter,
        limit,
        offset,
        search,
        sortBy,
        sortOrder,
      );
      rows = result.rows;
      count = result.count;
    } else {
      filter.deleted_at = null;
      const result = await this.repository.findAll(
        filter,
        limit,
        offset,
        search,
        sortBy,
        sortOrder,
      );
      rows = result.rows;
      count = result.count;
    }

    return {
      users: rows.map(mapUserToDTO),
      meta: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  public async restoreUser(id: number, actor?: UserActor) {
    const user = await this.repository.findByIdWithDeleted(id);
    if (!user) {
      throw new AppError("User not found", ErrorCodes.SYSTEM_NOT_FOUND, 404);
    }
    this.assertActorCanAccessUser(actor, mapUserToDTO(user));
    // Restoring an ACTIVE account takes a licence seat back (platform administrator exempt).
    if (String((user as any).status) === "ACTIVE") {
      await assertSeatAvailable({ email: (user as any).email });
    }
    await this.repository.restore(id);
    return true;
  }

  public async removeUser(id: number, actor?: UserActor) {
    const user = await this.repository.findById(id);
    if (!user)
      throw new AppError("User not found", ErrorCodes.SYSTEM_NOT_FOUND, 404);
    this.assertActorCanAccessUser(actor, mapUserToDTO(user));
    this.assertNotDestroyingPlatformAdmin(user, { remove: true });

    await this.repository.softDelete(id);
    return true;
  }

  public async updateUser(
    id: number,
    actor: UserActor | undefined,
    payload: {
      full_name?: string;
      email?: string;
      phone?: string;
      password?: string;
      roles?: string[];
      office_id?: number | null;
      department_id?: number | null;
      service_ids?: number[];
      replace_service_assignments?: boolean;
      active?: boolean;
      status?: "ACTIVE" | "INACTIVE";
    },
  ) {
    const user = await this.repository.findById(id);
    if (!user || this.isUserRemoved(user)) {
      throw new AppError("User not found", ErrorCodes.SYSTEM_NOT_FOUND, 404);
    }
    this.assertActorCanAccessUser(actor, mapUserToDTO(user));
    this.assertNotDestroyingPlatformAdmin(user, {
      status: payload.status ?? (payload.active === false ? "INACTIVE" : undefined),
      email: payload.email,
      roles: payload.roles,
    });

    const beforeSnapshot = userAuditSnapshot(mapUserToDTO(user));

    const result = await withTransaction(async (transaction) => {
      const updatePayload: Record<string, string | null | number> = {};

      if (typeof payload.full_name === "string") {
        updatePayload.full_name = payload.full_name.trim();
      }

      if (typeof payload.email === "string") {
        const normalizedEmail = payload.email.trim().toLowerCase();
        const existing = await this.authRepository.findUserByEmail(
          normalizedEmail,
          transaction,
        );
        if (existing && Number((existing as any).id) !== id) {
          throw new AppError(
            "Email already in use",
            ErrorCodes.INVALID_INPUT,
            409,
          );
        }
        updatePayload.email = normalizedEmail;
      }

      if (typeof payload.phone === "string") {
        updatePayload.phone = payload.phone.trim() || null;
      }

      if (typeof payload.password === "string" && payload.password.trim()) {
        const passwordHash = await bcrypt.hash(payload.password, 12);
        updatePayload.password_hash = passwordHash;
      }

      if (payload.status) {
        updatePayload.status = payload.status;
      } else if (typeof payload.active === "boolean") {
        updatePayload.status = payload.active ? "ACTIVE" : "INACTIVE";
      }

      // Activating an account that is not ACTIVE takes a licence seat (an already-active account
      // being edited, or a deactivation, never does).
      if (
        updatePayload.status === "ACTIVE" &&
        String((user as any).status) !== "ACTIVE"
      ) {
        await assertSeatAvailable({ email: (user as any).email, transaction });
      }

      const scopedOfficeId = this.getActorManagedOfficeId(actor);
      const hasOfficeInPayload = Object.prototype.hasOwnProperty.call(
        payload,
        "office_id",
      );
      const hasDepartmentInPayload = Object.prototype.hasOwnProperty.call(
        payload,
        "department_id",
      );

      if (hasOfficeInPayload) {
        if (payload.office_id === null) {
          if (scopedOfficeId !== undefined) {
            throw new AppError(
              "Office-scoped admins cannot clear office assignments",
              ErrorCodes.AUTH_FORBIDDEN,
              403,
            );
          }
          updatePayload.office_id = null as any;
        } else if (typeof payload.office_id === "number") {
          if (
            scopedOfficeId !== undefined &&
            Number(payload.office_id) !== Number(scopedOfficeId)
          ) {
            throw new AppError(
              "Office-scoped admins can only assign users within their own office",
              ErrorCodes.AUTH_FORBIDDEN,
              403,
            );
          }
          updatePayload.office_id = Number(payload.office_id);
        }
      }

      const normalizedRoles = payload.roles
        ? normalizeRoles(payload.roles)
        : mapUserToDTO(user).roles;
      // updateUser writes roles too (see the assignRoles call further down),
      // so it is a third route to the same escalation as createUser and
      // setUserRoles. Only checked when roles were actually submitted —
      // otherwise an admin editing a phone number on an existing super_admin
      // would be refused for roles they never touched.
      if (payload.roles) {
        assertActorMayAssignRoles(actor, normalizedRoles);
      }
      const hasHostRole = normalizedRoles.some((role: string) =>
        isHostRole(role),
      );
      const effectiveOfficeId =
        hasOfficeInPayload && typeof payload.office_id === "number"
          ? Number(payload.office_id)
          : hasOfficeInPayload && payload.office_id === null
            ? null
            : Number((user as any).office_id ?? 0) || null;

      if (hasDepartmentInPayload && payload.department_id != null) {
        const department = await this.repository.findDepartmentById(
          Number(payload.department_id),
          transaction,
        );
        if (!department) {
          throw new AppError(
            "Assigned department was not found",
            ErrorCodes.SYSTEM_NOT_FOUND,
            404,
          );
        }
        if (
          effectiveOfficeId &&
          Number((department as any).office_id) !== Number(effectiveOfficeId)
        ) {
          throw new AppError(
            "Assigned department does not belong to selected office",
            ErrorCodes.INVALID_INPUT,
            400,
          );
        }
      }

      if (Object.keys(updatePayload).length > 0) {
        await this.repository.update(id, updatePayload, transaction);
      }

      if (payload.roles) {
        await this.authRepository.assignRoles(id, normalizedRoles, transaction);
      }

      if (hasHostRole) {
        const host = await this.upsertHostRecord(
          id,
          {
            officeId: hasOfficeInPayload
              ? (payload.office_id ?? null)
              : effectiveOfficeId,
            departmentId: hasDepartmentInPayload
              ? (payload.department_id ?? null)
              : undefined,
            active:
              typeof payload.active === "boolean"
                ? payload.active
                : payload.status === "INACTIVE"
                  ? false
                  : undefined,
          },
          transaction,
        );

        if (Array.isArray(payload.service_ids)) {
          await this.syncHostServiceAssignments(
            Number(host.id),
            payload.service_ids,
            payload.replace_service_assignments !== false,
            transaction,
          );
        }
      }

      const updated = await this.repository.findById(id, transaction);
      if (!updated) {
        throw new AppError("User not found", ErrorCodes.SYSTEM_NOT_FOUND, 404);
      }
      const updatedDto = mapUserToDTO(updated);
      const afterSnapshot = userAuditSnapshot(updatedDto);

      // Same transaction as the change itself (logAudit rethrows when given
      // one, so a failed audit insert rolls the whole edit back).
      const changedFields = (
        Object.keys(afterSnapshot) as (keyof typeof afterSnapshot)[]
      ).filter(
        (key) =>
          JSON.stringify(afterSnapshot[key]) !==
          JSON.stringify(beforeSnapshot[key]),
      );
      if (changedFields.length > 0) {
        await logAudit(
          actor?.id ?? null,
          "USER_UPDATE",
          "User",
          id,
          pickFields(beforeSnapshot, changedFields),
          pickFields(afterSnapshot, changedFields),
          transaction,
        );
      }
      if (payload.roles) {
        await logAudit(
          actor?.id ?? null,
          "USER_ROLES_CHANGE",
          "User",
          id,
          { roles: beforeSnapshot.roles },
          { roles: afterSnapshot.roles },
          transaction,
        );
      }
      if (updatePayload.password_hash) {
        // Only the fact of the change. Never the password or its hash.
        await logAudit(
          actor?.id ?? null,
          "USER_PASSWORD_SET_BY_ADMIN",
          "User",
          id,
          null,
          { set_by: actor?.id ?? null },
          transaction,
        );
      }
      return updatedDto;
    });

    // FIX: deactivating a user or changing their roles used to have zero
    // effect on any access token already issued to them — it kept working,
    // at its old privilege level, until it naturally expired. Revoke after
    // the transaction commits (this is a Redis write, not part of the DB
    // transaction). Any non-ACTIVE status (INACTIVE or SUSPENDED) must revoke:
    // login/refresh/verifySession all block on SUSPENDED, so a suspended user's
    // live token would otherwise keep working until it expired.
    const deactivated =
      (typeof payload.status === "string" && payload.status !== "ACTIVE") ||
      payload.active === false;
    if (deactivated || payload.roles) {
      await revokeUserSessions(id);
    }

    return result;
  }

  public async setUserRoles(id: number, roles: string[], actor: UserActor) {
    if (!canManageUsers(actor.roles ?? [])) {
      throw new AppError(
        "You do not have permission to manage user roles",
        ErrorCodes.AUTH_FORBIDDEN,
        403,
      );
    }

    const normalizedRoles = normalizeRoles(roles);
    if (normalizedRoles.length === 0) {
      throw new AppError(
        "At least one valid role is required",
        ErrorCodes.INVALID_INPUT,
        400,
      );
    }

    // Before anything is written anywhere — including the SSO round-trip
    // below, which is the system of record. Self-promotion reaches this path
    // by passing the actor's own id, which assertActorCanAccessUser cannot
    // catch (the target's office trivially matches the actor's own).
    assertActorMayAssignRoles(actor, normalizedRoles);

    const targetUser = await this.repository.findById(id);
    if (!targetUser || this.isUserRemoved(targetUser)) {
      throw new AppError("User not found", ErrorCodes.SYSTEM_NOT_FOUND, 404);
    }
    this.assertActorCanAccessUser(actor, mapUserToDTO(targetUser));
    this.assertNotDestroyingPlatformAdmin(targetUser, { roles: normalizedRoles });

    // SSO is the role system-of-record (directive §6.3) — write through to it
    // first and fail closed. `guest` is excluded: it's a GMS business record,
    // not an SSO-grantable role (see SSO migration 008's own comment), so an
    // admin setting a user to guest-only clears their SSO grant rather than
    // rejecting the call. This must succeed before the local table below is
    // touched, so there is exactly one place these writes land.
    const email = (targetUser as any).email as string;
    const ssoRoles = normalizedRoles.filter((role) => role !== "guest");
    try {
      await setSsoGrantedRoles(email, ssoRoles, `gms-user:${actor.id}`);
    } catch (err) {
      throw new AppError(
        `Role change was not applied — SSO is unreachable or rejected it: ${(err as Error).message}`,
        ErrorCodes.SYSTEM_INTERNAL_ERROR,
        502,
      );
    }

    const scopedOfficeId = this.getActorManagedOfficeId(actor);
    const targetOfficeId =
      Number(
        (targetUser as any).office_id ??
          (targetUser as any).host?.office_id ??
          0,
      ) || null;
    if (
      scopedOfficeId !== undefined &&
      targetOfficeId !== null &&
      scopedOfficeId !== targetOfficeId
    ) {
      throw new AppError(
        "You can only manage users within your assigned office",
        ErrorCodes.AUTH_FORBIDDEN,
        403,
      );
    }

    const rolesBefore = mapUserToDTO(targetUser).roles;
    const updated = await withTransaction(async (transaction) => {
      await this.authRepository.assignRoles(id, normalizedRoles, transaction);
      if (normalizedRoles.some((role) => isHostRole(role))) {
        await this.upsertHostRecord(
          id,
          {
            officeId: Number((targetUser as any).office_id ?? 0) || null,
            active: true,
          },
          transaction,
        );
      }
      const reloaded = await this.repository.findById(id, transaction);
      await logAudit(
        actor.id,
        "USER_ROLES_CHANGE",
        "User",
        id,
        { roles: rolesBefore },
        { roles: reloaded ? mapUserToDTO(reloaded).roles : normalizedRoles },
        transaction,
      );
      return reloaded;
    });
    if (!updated)
      throw new AppError("User not found", ErrorCodes.SYSTEM_NOT_FOUND, 404);

    // Role changes are baked into the access token at mint time — revoke so
    // an already-issued token can't keep acting under the old role set.
    await revokeUserSessions(id);

    return mapUserToDTO(updated);
  }
  public async createUser(
    actor: UserActor,
    payload: {
      full_name?: string;
      email: string;
      phone?: string;
      password: string;
      roles: string[];
      office_id?: number | null;
      department_id?: number | null;
      service_ids?: number[];
      replace_service_assignments?: boolean;
      active?: boolean;
      company?: string;
      government_id?: string;
      document_url?: string;
    },
  ) {
    if (!canManageUsers(actor.roles ?? [])) {
      throw new AppError(
        "You do not have permission to create users",
        ErrorCodes.AUTH_FORBIDDEN,
        403,
      );
    }

    return withTransaction(async (transaction) => {
      const normalizedEmail = payload.email.trim().toLowerCase();
      const normalizedPhone = payload.phone?.trim() || null;

      // 1. Unique email check
      const existingEmail = await this.authRepository.findUserByEmail(
        normalizedEmail,
        transaction,
      );
      if (existingEmail) {
        throw new AppError(
          "Email address is already in use.",
          ErrorCodes.INVALID_INPUT,
          409,
        );
      }

      // 2. Unique phone check (if provided)
      if (normalizedPhone) {
        const existingPhone = await this.authRepository.findUserByPhone(
          normalizedPhone,
          transaction,
        );
        if (existingPhone) {
          throw new AppError(
            "Phone number is already in use.",
            ErrorCodes.INVALID_INPUT,
            409,
          );
        }
      }

      const normalizedRoles = normalizeRoles(payload.roles);

      if (normalizedRoles.length === 0) {
        throw new AppError(
          "At least one valid role is required for the new user.",
          ErrorCodes.INVALID_INPUT,
          400,
        );
      }

      // createUserSchema accepts any role string, and requireRole(['admin'])
      // lets an office-scoped admin reach this endpoint — so without this an
      // office admin could mint a platform-wide super_admin account.
      assertActorMayAssignRoles(actor, normalizedRoles);

      const provisioning = await this.validateProvisioning(
        actor,
        normalizedRoles,
        payload,
      );

      const password_hash = await bcrypt.hash(payload.password, 12);

      // 3. Database user creation (a new ACTIVE account takes a licence seat)
      if (payload.active !== false) {
        await assertSeatAvailable({ email: normalizedEmail, transaction });
      }
      let user;
      try {
        user = await this.authRepository.createUser(
          {
            full_name:
              payload.full_name?.trim() || normalizedEmail.split("@")[0],
            email: normalizedEmail,
            phone: normalizedPhone,
            office_id: provisioning.officeId,
            password_hash,
            status: payload.active === false ? "INACTIVE" : "ACTIVE",
            requires_password_change: true,
          },
          transaction,
        );
      } catch (error: any) {
        if (error.name === "SequelizeUniqueConstraintError") {
          const field = error.errors?.[0]?.path || "field";
          throw new AppError(
            `A user with this ${field} already exists.`,
            ErrorCodes.INVALID_INPUT,
            409,
          );
        }
        if (error.name === "SequelizeForeignKeyConstraintError") {
          throw new AppError(
            `The selected office or department assignment is invalid.`,
            ErrorCodes.INVALID_INPUT,
            400,
          );
        }
        throw error; // Rethrow as 500
      }

      await this.authRepository.assignRoles(
        user.id,
        normalizedRoles,
        transaction,
      );

      if (normalizedRoles.includes("guest")) {
        await this.authRepository.findOrCreateGuestProfile(
          user.id,
          {
            company: payload.company,
            government_id: payload.government_id,
            document_url: payload.document_url,
          },
          transaction,
        );
      }

      if (normalizedRoles.some((role) => isHostRole(role))) {
        const host = await this.repository.createHostProfile(
          {
            user_id: user.id,
            office_id: provisioning.officeId,
            department_id: provisioning.departmentId,
            active: payload.active !== false,
          },
          transaction,
        );
        await this.authRepository.findOrCreateHostProfile(
          user.id,
          {},
          transaction,
        );
        if (Array.isArray(payload.service_ids)) {
          await this.syncHostServiceAssignments(
            Number((host as any).id),
            payload.service_ids,
            payload.replace_service_assignments !== false,
            transaction,
          );
        }
      }

      const hydrated = await this.repository.findById(user.id, transaction);
      if (!hydrated) {
        throw new AppError(
          "Created user could not be loaded from database.",
          ErrorCodes.SYSTEM_INTERNAL_ERROR,
          500,
        );
      }

      const createdDto = mapUserToDTO(hydrated);
      await logAudit(
        actor.id,
        "USER_CREATE",
        "User",
        user.id,
        null,
        userAuditSnapshot(createdDto),
        transaction,
      );

      return createdDto;
    });
  }

  private async validateProvisioning(
    actor: UserActor,
    normalizedRoles: string[],
    payload: { office_id?: number | null; department_id?: number | null },
  ) {
    const needsOfficeScopedAdmin = normalizedRoles.includes("admin");
    const needsReceptionOffice = normalizedRoles.includes("reception");
    const needsHostProvisioning = normalizedRoles.some((role) =>
      isHostRole(role),
    );
    const actorScopedOfficeId = this.getActorManagedOfficeId(actor);

    const effectiveOfficeId = actorScopedOfficeId ?? payload.office_id ?? null;
    if (
      actorScopedOfficeId !== undefined &&
      effectiveOfficeId !== actorScopedOfficeId
    ) {
      throw new AppError(
        "Office-scoped admins can only provision users within their own office",
        ErrorCodes.AUTH_FORBIDDEN,
        403,
      );
    }

    if (!payload.department_id) {
      return {
        officeId:
          (needsOfficeScopedAdmin ||
            needsReceptionOffice ||
            needsHostProvisioning) &&
          actorScopedOfficeId !== undefined &&
          !effectiveOfficeId
            ? actorScopedOfficeId
            : effectiveOfficeId,
        departmentId: null,
      };
    }

    const department = await this.repository.findDepartmentById(
      payload.department_id,
    );
    if (!department) {
      throw new AppError(
        "Assigned department was not found",
        ErrorCodes.SYSTEM_NOT_FOUND,
        404,
      );
    }

    if (
      effectiveOfficeId &&
      Number((department as any).office_id) !== Number(effectiveOfficeId)
    ) {
      throw new AppError(
        "Assigned department does not belong to the selected office",
        ErrorCodes.INVALID_INPUT,
        400,
      );
    }

    return {
      officeId: effectiveOfficeId ?? Number((department as any).office_id),
      departmentId: Number(payload.department_id),
    };
  }

  private getActorManagedOfficeId(actor?: UserActor) {
    if (!actor || hasGlobalOfficeScope(actor.roles ?? [])) {
      return undefined;
    }

    if (
      (actor.roles ?? []).some(
        (role) => isAdminRole(role) || isReceptionRole(role),
      )
    ) {
      if (!actor.office_id) {
        throw new AppError(
          "Office-scoped staff access requires an office assignment",
          ErrorCodes.AUTH_FORBIDDEN,
          403,
        );
      }

      return Number(actor.office_id);
    }

    return undefined;
  }

  /**
   * The platform administrator is invincible (shared/auth/platform-admin.ts). Everyone else already gets "user not found" for it; this is the case that remains,
   * the account acting on itself: it may change its own details, but it cannot delete, disable, rename away from its marker or lose its super role by any
   * route of this service (the database refuses the same things, migration 20261203000000).
   */
  private assertNotDestroyingPlatformAdmin(
    target: { email?: unknown },
    change: { remove?: boolean; status?: string; email?: string; roles?: string[] },
  ) {
    if (!isPlatformAdminEmail(target.email)) return;
    const destroys =
      change.remove === true ||
      (change.status !== undefined && change.status !== "ACTIVE") ||
      (change.email !== undefined && !isPlatformAdminEmail(change.email)) ||
      (change.roles !== undefined && !normalizeRoles(change.roles).includes("super_admin"));
    if (destroys) {
      throw new AppError("This account cannot be changed that way.", ErrorCodes.AUTH_FORBIDDEN, 403);
    }
  }

  private assertActorCanAccessUser(
    actor: UserActor | undefined,
    user: ReturnType<typeof mapUserToDTO>,
  ) {
    // The platform administrator does not exist for anyone but itself: read, edit,
    // delete, restore and set-roles all answer "not found" (shared/auth/platform-admin.ts).
    // Checked before the scope early-returns below, which would let a global admin through.
    if (isPlatformAdminEmail(user.email) && Number(actor?.id ?? 0) !== Number(user.id)) {
      throw new AppError("User not found", ErrorCodes.SYSTEM_NOT_FOUND, 404);
    }
    if (!actor) {
      return;
    }

    const scopedOfficeId = this.getActorManagedOfficeId(actor);
    if (scopedOfficeId === undefined) {
      return;
    }

    if (Number(user.office_id ?? 0) !== Number(scopedOfficeId)) {
      throw new AppError(
        "That user is outside your office scope",
        ErrorCodes.AUTH_FORBIDDEN,
        403,
      );
    }
  }

  private async upsertHostRecord(
    userId: number,
    options: {
      officeId?: number | null;
      departmentId?: number | null;
      active?: boolean;
    },
    transaction?: any,
  ) {
    const existing = await this.repository.findHostByUserId(
      userId,
      transaction,
    );
    if (!existing) {
      return this.repository.createHostProfile(
        {
          user_id: userId,
          office_id: options.officeId ?? null,
          department_id: options.departmentId ?? null,
          active: options.active ?? true,
        },
        transaction,
      );
    }

    const updatePayload: Record<string, any> = {};
    if (options.officeId !== undefined) {
      updatePayload.office_id = options.officeId;
    }
    if (options.departmentId !== undefined) {
      updatePayload.department_id = options.departmentId;
    }
    if (options.active !== undefined) {
      updatePayload.active = options.active;
    }
    if (Object.keys(updatePayload).length > 0) {
      await (existing as any).update(updatePayload, { transaction });
    }
    return existing;
  }

  private async syncHostServiceAssignments(
    hostId: number,
    serviceIds: number[],
    replaceAssignments: boolean,
    transaction?: any,
  ) {
    const normalized = Array.from(
      new Set(serviceIds.map((id) => Number(id)).filter((id) => id > 0)),
    );

    if (replaceAssignments) {
      await ServiceHost.destroy({ where: { host_id: hostId }, transaction });
    }

    if (normalized.length > 0) {
      await Promise.all(
        normalized.map((serviceId) =>
          ServiceHost.findOrCreate({
            where: { host_id: hostId, service_id: serviceId },
            defaults: { host_id: hostId, service_id: serviceId },
            transaction,
          }),
        ),
      );
    }

    const touchedServiceIds = new Set<number>(normalized);
    const existingRows = await ServiceHost.findAll({
      where: { host_id: hostId },
      attributes: ["service_id"],
      transaction,
    });
    existingRows.forEach((row: any) =>
      touchedServiceIds.add(Number(row.service_id)),
    );

    await Promise.all(
      Array.from(touchedServiceIds).map(async (serviceId) => {
        const rows = await ServiceHost.findAll({
          where: { service_id: serviceId },
          attributes: ["host_id"],
          transaction,
        });
        const hostIds = rows.map((row: any) => Number(row.host_id));
        await Service.update(
          { host_ids: hostIds },
          { where: { id: serviceId }, transaction },
        );
      }),
    );
  }

  /**
   * Imports people from a spreadsheet: strict, all-or-nothing, and it never creates structure.
   *
   * 1. Plan (user.bulk-import.ts): every row is checked against the offices, departments and services that already exist and against the same
   *    role and office-scope rules the single-user screens apply. Any problem, on any row, refuses the whole file with every problem listed
   *    (details.rows) and nothing written.
   * 2. Apply, in one transaction: create or update each person, set roles, the guest profile or the host record, and link the host's services.
   *    For an existing person whose roles change, SSO (the role system of record) is written first, as setUserRoles does, and the person's
   *    sessions are revoked after the commit; if anything fails, the SSO changes already made are put back.
   */
  public async bulkImport(actor: UserActor, rows: any[]) {
    if (!canManageUsers(actor.roles ?? [])) {
      throw new AppError(
        "You do not have permission to import users",
        ErrorCodes.AUTH_FORBIDDEN,
        403,
      );
    }
    const scopedOfficeId = this.getActorManagedOfficeId(actor);

    const ssoWritten: Array<{ email: string; previous: string[] }> = [];
    const rolesChangedFor: number[] = [];
    let results: Array<Record<string, unknown>>;
    try {
      results = await withTransaction(async (transaction) => {
        const { items, problems } = await planBulkImport({
          rows,
          scopedOfficeId,
          assertRoles: (roles) => assertActorMayAssignRoles(actor, roles),
          transaction,
        });
        if (problems.length > 0) {
          throw bulkImportRefusal(problems);
        }

        // SSO is the role system of record: write it before the local rows, fail closed, as setUserRoles does.
        for (const item of items) {
          if (!item.existing || !item.rolesChanged || !item.roles) continue;
          const previous = (item.existing.roles ?? [])
            .map((r: any) => String(r.name))
            .filter((role: string) => role !== "guest");
          try {
            await setSsoGrantedRoles(
              item.email,
              item.roles.filter((role) => role !== "guest"),
              `gms-user:${actor.id}`,
            );
          } catch (err) {
            throw new AppError(
              `Row ${item.row} (${item.email}): the role change was not applied, so nothing was imported — SSO is unreachable or rejected it: ${(err as Error).message}`,
              ErrorCodes.SYSTEM_INTERNAL_ERROR,
              502,
            );
          }
          ssoWritten.push({ email: item.email, previous });
        }

        const done: Array<Record<string, unknown>> = [];
        for (const item of items) {
          let user: any = item.existing;
          const created = !user;
          try {
            if (user) {
              const update: Record<string, unknown> = {};
              if (item.fullName) update.full_name = item.fullName;
              if (item.setOffice) update.office_id = item.officeId;
              if (Object.keys(update).length > 0) {
                await user.update(update, { transaction });
              }
            } else {
              await assertSeatAvailable({ email: item.email, transaction });
              user = await this.authRepository.createUser(
                {
                  full_name: item.fullName,
                  email: item.email,
                  // Not a guessable password: the person signs in through SSO or sets one with "Forgot password".
                  password_hash: await hashUnusablePassword(),
                  office_id: item.officeId,
                  status: "ACTIVE",
                  requires_password_change: true,
                },
                transaction,
              );
            }

            if (item.roles && (created || item.rolesChanged)) {
              await this.authRepository.assignRoles(user.id, item.roles, transaction);
              if (!created) rolesChangedFor.push(Number(user.id));
            }

            if (item.guestProfile) {
              const profile: any = await this.authRepository.findOrCreateGuestProfile(
                user.id,
                {
                  company: item.guestProfile.company,
                  government_id: item.guestProfile.government_id,
                },
                transaction,
              );
              const fill: Record<string, unknown> = {};
              if (!profile.company && item.guestProfile.company) fill.company = item.guestProfile.company;
              if (!profile.government_id && item.guestProfile.government_id) {
                fill.government_id = item.guestProfile.government_id;
              }
              if (Object.keys(fill).length > 0) await profile.update(fill, { transaction });
            }

            if (item.makesHost) {
              await this.authRepository.findOrCreateHostProfile(user.id, {}, transaction);
              const officeId = item.officeId;
              const host: any = await this.upsertHostRecord(
                Number(user.id),
                {
                  officeId,
                  ...(item.departmentId !== null ? { departmentId: item.departmentId } : {}),
                  active: true,
                },
                transaction,
              );
              if (item.serviceIds.length > 0) {
                await this.syncHostServiceAssignments(
                  Number(host.id),
                  item.serviceIds,
                  false,
                  transaction,
                );
              }
            } else if (item.existingHost && item.departmentId !== null) {
              // A person who is a host record but whose roles no longer make them one, moved to another office with a department.
              await this.upsertHostRecord(
                Number(user.id),
                { officeId: item.officeId, departmentId: item.departmentId },
                transaction,
              );
            }
          } catch (err: any) {
            if (err instanceof AppError) {
              throw new AppError(
                `Row ${item.row} (${item.email}): ${err.message}${err.code === ErrorCodes.LICENSE_SEAT_LIMIT ? " Nothing was imported." : ""}`,
                err.code,
                err.statusCode,
                err.details,
              );
            }
            if (
              err?.name === "SequelizeValidationError" ||
              err?.name === "SequelizeUniqueConstraintError" ||
              err?.name === "SequelizeForeignKeyConstraintError"
            ) {
              throw new AppError(
                `Row ${item.row} (${item.email}): the database refused it (${err.message}), so nothing was imported.`,
                ErrorCodes.INVALID_INPUT,
                400,
              );
            }
            throw err;
          }

          done.push({
            success: true,
            row: item.row,
            email: item.email,
            action: created ? "created" : item.changes.length > 0 ? "updated" : "unchanged",
            ...(item.changes.length > 0 ? { changes: item.changes } : {}),
            ...(item.notes.length > 0 ? { notes: item.notes } : {}),
          });
        }

        await logAudit(
          actor.id,
          "USER_BULK_IMPORT",
          "User",
          "bulk",
          null,
          {
            count: done.length,
            created: done.filter((r) => r.action === "created").length,
            emails: done.map((r) => r.email),
          },
          transaction,
        );
        return done;
      });
    } catch (err) {
      // Put back what was already written to SSO for people whose local change did not happen.
      for (const written of ssoWritten.reverse()) {
        try {
          await setSsoGrantedRoles(written.email, written.previous, `gms-user:${actor.id}:rollback`);
        } catch {
          /* best effort: SSO was unreachable or refused; the operator sees the original error below */
        }
      }
      throw err;
    }

    // Role changes are baked into the access token at mint time: revoke, so a token already issued cannot keep the old role set.
    for (const id of rolesChangedFor) {
      await revokeUserSessions(id);
    }
    return results;
  }
}
