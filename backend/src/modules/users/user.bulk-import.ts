/**
 * Planning half of the spreadsheet user import (UserService.bulkImport applies what this decides).
 *
 * Why it exists (owner, 2026-12-08: "fix the bulk so that it must match"): the old import used findOrCreate for every office, department and
 * service named in the file, and quietly fell back to "Head Office" / "General" when a cell was empty. A typo therefore made a NEW office
 * ("Example City Hq"), a new department and a new service, and put real people into them; a blank cell put people in a place nobody chose.
 * The platform's other structure screens (Offices, Departments, Services, the organisation import) are where structure is made; a people
 * import only ever refers to what is already there.
 *
 * The rules, all checked BEFORE anything is written, for every row, so one report lists everything that has to be fixed:
 *   - an office, department or service named in a cell must match an existing, active one (case and extra spaces are ignored, nothing else);
 *     the department is looked up inside the row's office and a service inside that department; a miss names the closest match and lists
 *     what exists. Nothing is created.
 *   - a blank cell never invents a place. An office-scoped administrator's blank office is their own office (the rule createUser already
 *     applies); anyone else's blank office is an error for a person whose roles belong to an office (admin, reception, host); a host also needs
 *     a department. An existing person's blank cells leave what they have unchanged.
 *   - an office-scoped administrator can import only into their own office and only touch people of their own office (as every other user
 *     screen already requires).
 *   - role words must be real roles; the same refusals that apply to creating or editing a person apply (only a super_admin grants a super
 *     role, super and office roles cannot be mixed).
 *   - the same address twice in one file, an address that belongs to a deactivated or deleted account, and the platform administrator's
 *     address are refused.
 * Any problem anywhere means nothing is imported.
 */
import { Op } from "sequelize";
import { AppError } from "../../core/errors/AppError";
import { ErrorCodes } from "../../core/errors/errorCodes";
import { isPlatformAdminEmail } from "../../shared/auth/platform-admin";
import {
  isHostRole,
  isOfficeScopedRole,
  normalizeRoleName,
  ROLE_NAMES,
} from "../../shared/auth/roles";
import {
  Department,
  Host,
  Office,
  Role,
  Service,
  User,
} from "../../infrastructure/database/models";

export interface BulkImportProblem {
  row: number;
  email: string;
  message: string;
  status?: number;
  code?: ErrorCodes;
}

export interface BulkImportItem {
  /** The spreadsheet row (the header is row 1, so the first person is row 2). */
  row: number;
  email: string;
  existing: any | null;
  /** The name to write, or null to leave it as it is. */
  fullName: string | null;
  /** The roles the file asks for, or null to keep the person's roles. */
  roles: string[] | null;
  rolesChanged: boolean;
  /** The roles the person will have after the import. */
  finalRoles: string[];
  /** The office the person will be in (null: none), and whether that is a change to write. */
  officeId: number | null;
  setOffice: boolean;
  /** The department to put the host in, or null to leave the host's department as it is. */
  departmentId: number | null;
  makesHost: boolean;
  existingHost: any | null;
  serviceIds: number[];
  guestProfile: { company: string; government_id: string } | null;
  notes: string[];
  changes: string[];
}

type RowError = { message: string; status?: number; code?: ErrorCodes };

const clean = (value: unknown) => String(value ?? "").trim();
const norm = (value: unknown) => clean(value).replace(/\s+/g, " ").toLowerCase();
const splitList = (value: unknown) =>
  clean(value)
    .split(/[,;|\n]/)
    .map(clean)
    .filter(Boolean);

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES = Object.values(ROLE_NAMES).join(", ");

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const held = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = held;
    }
  }
  return row[b.length];
}

/** The existing name closest to what was typed, or null when nothing is close enough to be a likely slip. */
export function closestName(wanted: string, names: string[]): string | null {
  const w = norm(wanted);
  if (!w) return null;
  let best: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const name of names) {
    const candidate = norm(name);
    // One name inside the other is a close match only when the shorter is a real word (an office called "t" is inside everything).
    const contains = Math.min(w.length, candidate.length) >= 4 && (candidate.includes(w) || w.includes(candidate));
    const score = contains ? 1 : distance(w, candidate);
    if (score < bestScore) {
      best = name;
      bestScore = score;
    }
  }
  return best !== null && bestScore <= Math.max(2, Math.floor(w.length / 3)) ? best : null;
}

const listOf = (names: string[]) =>
  names.length === 0
    ? "none yet"
    : names.slice(0, 8).join(", ") + (names.length > 8 ? `, and ${names.length - 8} more` : "");

const didYouMean = (wanted: string, names: string[]) => {
  const guess = closestName(wanted, names);
  return guess ? ` Did you mean "${guess}"?` : "";
};

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((x) => b.includes(x));
}

export async function planBulkImport(input: {
  rows: any[];
  /** The importing administrator's own office when they are office-scoped; undefined for a global administrator. */
  scopedOfficeId: number | undefined;
  /** The same role refusals createUser and setUserRoles apply; throws AppError. */
  assertRoles: (roles: string[]) => void;
  transaction?: any;
}): Promise<{ items: BulkImportItem[]; problems: BulkImportProblem[] }> {
  const { rows, scopedOfficeId, assertRoles, transaction } = input;

  const [offices, departments, services] = await Promise.all([
    Office.findAll({ transaction }) as Promise<any[]>,
    Department.findAll({ transaction }) as Promise<any[]>,
    Service.findAll({ transaction }) as Promise<any[]>,
  ]);
  const officeName = (id: unknown) => offices.find((o) => Number(o.id) === Number(id))?.name ?? "that office";
  const activeOfficeNames = offices.filter((o) => o.active !== false).map((o) => String(o.name));

  const wantedEmails = Array.from(
    new Set(rows.map((r) => clean(r?.email).toLowerCase()).filter((e) => EMAIL_SHAPE.test(e))),
  );
  const people: any[] = wantedEmails.length
    ? ((await User.findAll({
        where: { email: { [Op.in]: wantedEmails } },
        paranoid: false,
        include: [{ model: Role, as: "roles", through: { attributes: [] } }],
        transaction,
      })) as any[])
    : [];
  const personByEmail = new Map<string, any>(people.map((p) => [String(p.email).toLowerCase(), p]));
  const hostRows: any[] = people.length
    ? ((await Host.findAll({
        where: { user_id: { [Op.in]: people.map((p) => Number(p.id)) } },
        transaction,
      })) as any[])
    : [];
  const hostByUserId = new Map<number, any>(hostRows.map((h) => [Number(h.user_id), h]));

  const items: BulkImportItem[] = [];
  const problems: BulkImportProblem[] = [];
  const firstRowOfEmail = new Map<string, number>();

  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i] ?? {};
    const rowNo = i + 2;
    const email = clean(raw.email).toLowerCase();
    const errs: RowError[] = [];
    const err = (message: string, status?: number, code?: ErrorCodes) => errs.push({ message, status, code });
    const flush = () => errs.forEach((e) => problems.push({ row: rowNo, email, ...e }));

    // ---- the address ------------------------------------------------------------------------------------------------------------------
    if (!email) {
      err("The email address is empty.");
      flush();
      continue;
    }
    if (!EMAIL_SHAPE.test(email)) {
      err(`"${email}" is not a valid email address.`);
      flush();
      continue;
    }
    if (isPlatformAdminEmail(email)) {
      err("This address cannot be imported.");
      flush();
      continue;
    }
    const seenOn = firstRowOfEmail.get(email);
    if (seenOn !== undefined) {
      err(`The same address is already on row ${seenOn} of this file.`);
      flush();
      continue;
    }
    firstRowOfEmail.set(email, rowNo);

    const existing = personByEmail.get(email) ?? null;
    if (existing && existing.deleted_at) {
      err("This address belongs to a deleted account. Restore it under Users instead of importing it.");
      flush();
      continue;
    }
    if (existing && existing.status === "INACTIVE") {
      err("This account is deactivated. Reactivate it under Users first.");
      flush();
      continue;
    }
    if (
      existing &&
      scopedOfficeId !== undefined &&
      Number(existing.office_id ?? 0) !== scopedOfficeId
    ) {
      err("This person is outside your office, so you cannot change them.", 403, ErrorCodes.AUTH_FORBIDDEN);
      flush();
      continue;
    }
    const existingHost = existing ? hostByUserId.get(Number(existing.id)) ?? null : null;

    // ---- roles ------------------------------------------------------------------------------------------------------------------------
    const roleWords = splitList(raw.roles);
    const roles: string[] = [];
    const unknownWords: string[] = [];
    for (const word of roleWords) {
      const role = normalizeRoleName(word);
      if (!role) unknownWords.push(word);
      else if (!roles.includes(role)) roles.push(role);
    }
    if (unknownWords.length) {
      err(`Unknown role${unknownWords.length > 1 ? "s" : ""}: ${unknownWords.join(", ")}. The roles are ${VALID_ROLES}.`);
    } else if (roleWords.length === 0 && !existing) {
      err(`The roles cell is empty. A new person needs at least one role (${VALID_ROLES}).`);
    } else if (roles.length) {
      try {
        assertRoles(roles);
      } catch (e: any) {
        if (!(e instanceof AppError)) throw e;
        err(e.message, e.statusCode, e.code);
      }
    }
    const existingRoles: string[] = existing ? (existing.roles ?? []).map((r: any) => String(r.name)) : [];
    const rolesGiven = roles.length > 0 && unknownWords.length === 0;
    const finalRoles = rolesGiven ? roles : existingRoles;
    const rolesChanged = Boolean(existing) && rolesGiven && !sameSet(roles, existingRoles);
    const makesHost = finalRoles.some(isHostRole);

    // ---- office -----------------------------------------------------------------------------------------------------------------------
    const officeCell = clean(raw.office_name);
    let office: any | null = null;
    let officeFailed = false;
    if (officeCell) {
      const matches = offices.filter((o) => norm(o.name) === norm(officeCell));
      if (matches.length === 0) {
        err(
          `Office "${officeCell}" does not exist.${didYouMean(officeCell, activeOfficeNames)} Existing offices: ${listOf(activeOfficeNames)}. ` +
            `An import never creates an office; add it under Offices first.`,
        );
        officeFailed = true;
      } else if (matches.length > 1) {
        err(`More than one office is called "${officeCell}". Rename one of them under Offices first.`);
        officeFailed = true;
      } else if (matches[0].active === false) {
        err(`Office "${matches[0].name}" is deactivated.`);
        officeFailed = true;
      } else {
        office = matches[0];
      }
    }
    if (!officeFailed && scopedOfficeId !== undefined) {
      if (office && Number(office.id) !== scopedOfficeId) {
        err(
          `You can only import people into your own office (${officeName(scopedOfficeId)}), not "${office.name}".`,
          403,
          ErrorCodes.AUTH_FORBIDDEN,
        );
        officeFailed = true;
      } else if (!office) {
        office = offices.find((o) => Number(o.id) === scopedOfficeId) ?? null;
      }
    }
    let officeId: number | null = office ? Number(office.id) : null;
    const currentOfficeId = existing ? Number(existing.office_id ?? 0) || null : null;
    let setOffice = false;
    if (existing) {
      setOffice = officeId !== null && officeId !== currentOfficeId;
      if (officeId === null) officeId = currentOfficeId;
    } else {
      setOffice = officeId !== null;
    }
    if (!officeFailed && officeId === null && finalRoles.some(isOfficeScopedRole)) {
      err(
        `The office cell is empty. A person with the admin, reception or host role belongs to an office; write one of: ${listOf(activeOfficeNames)}.`,
      );
    }

    // ---- department -------------------------------------------------------------------------------------------------------------------
    const deptCell = clean(raw.department_name);
    let department: any | null = null;
    let deptErrored = false;
    if (deptCell && !officeFailed) {
      if (officeId === null) {
        err("A department is written but the office cell is empty, so there is nowhere to look for it.");
        deptErrored = true;
      } else {
        const inOffice = departments.filter((d) => Number(d.office_id) === officeId);
        const matches = inOffice.filter((d) => norm(d.name) === norm(deptCell));
        if (matches.length === 0 || matches.length > 1) deptErrored = true;
        if (matches.length === 0) {
          const elsewhere = Array.from(
            new Set(
              departments
                .filter((d) => norm(d.name) === norm(deptCell))
                .map((d) => String(officeName(d.office_id))),
            ),
          );
          err(
            `Department "${deptCell}" does not exist in ${officeName(officeId)}.` +
              (elsewhere.length
                ? ` A department with that name is in ${elsewhere.join(", ")}; check the office cell.`
                : didYouMean(deptCell, inOffice.map((d) => String(d.name)))) +
              ` Departments there: ${listOf(inOffice.map((d) => String(d.name)))}. An import never creates a department; add it under Departments first.`,
          );
        } else if (matches.length > 1) {
          err(`More than one department in ${officeName(officeId)} is called "${deptCell}". Rename one of them first.`);
        } else {
          department = matches[0];
        }
      }
    }
    const notes: string[] = [];
    if (department && !makesHost && !(existingHost && setOffice)) {
      notes.push("The department was not used: only hosts belong to a department.");
      department = null;
    }
    if (!officeFailed) {
      if (makesHost && !department && !existingHost && !deptErrored) {
        err("The department cell is empty. A host belongs to a department.");
      } else if (existingHost && setOffice && !department && !deptErrored) {
        err(
          `This person is a host in ${officeName(existingHost.office_id)}. Moving them to ${officeName(officeId)} needs a department there; fill the department cell.`,
        );
      }
    }

    // ---- services ---------------------------------------------------------------------------------------------------------------------
    const serviceNames = Array.from(new Set(splitList(raw.services)));
    const serviceIds: number[] = [];
    if (serviceNames.length) {
      if (!makesHost) {
        err("Services are written but this row is not a host; only a host can be given services.");
      } else if (!officeFailed) {
        const departmentId = department
          ? Number(department.id)
          : existingHost && !setOffice
            ? Number(existingHost.department_id ?? 0) || null
            : null;
        if (officeId === null || departmentId === null) {
          if (!deptErrored) err("Services are written but the host has no department to look them up in; fill the department cell.");
        } else {
          const inDepartment = services.filter(
            (s) => Number(s.office_id) === officeId && Number(s.department_id) === departmentId,
          );
          for (const name of serviceNames) {
            const matches = inDepartment.filter((s) => norm(s.name) === norm(name));
            if (matches.length === 1) {
              serviceIds.push(Number(matches[0].id));
            } else if (matches.length > 1) {
              err(`More than one service in that department is called "${name}". Rename one of them first.`);
            } else {
              const sameOffice = services.filter(
                (s) => Number(s.office_id) === officeId && norm(s.name) === norm(name),
              );
              err(
                `Service "${name}" does not exist in that department.` +
                  (sameOffice.length
                    ? " A service with that name exists in another department of the same office; check the department cell."
                    : didYouMean(name, inDepartment.map((s) => String(s.name)))) +
                  ` Services there: ${listOf(inDepartment.map((s) => String(s.name)))}. An import never creates a service; add it under Services first.`,
              );
            }
          }
        }
      }
    }

    // ---- name and guest details -------------------------------------------------------------------------------------------------------
    const nameCell = clean(raw.full_name);
    const fullName = existing
      ? nameCell && nameCell !== existing.full_name
        ? nameCell
        : null
      : nameCell || email.split("@")[0];
    const company = clean(raw.company);
    const governmentId = clean(raw.government_id);
    const isGuest = finalRoles.includes("guest");
    if (!isGuest && (company || governmentId)) {
      notes.push("The company and ID number were not kept: they are only for guests.");
    }

    if (errs.length) {
      flush();
      continue;
    }

    const changes: string[] = [];
    if (existing) {
      if (fullName) changes.push("name");
      if (setOffice) changes.push("office");
      if (rolesChanged) changes.push("roles");
      if (department) changes.push("department");
      if (serviceIds.length) changes.push("services");
    }
    items.push({
      row: rowNo,
      email,
      existing,
      fullName,
      roles: rolesGiven ? roles : null,
      rolesChanged,
      finalRoles,
      officeId,
      setOffice,
      departmentId: department ? Number(department.id) : null,
      makesHost,
      existingHost,
      serviceIds,
      guestProfile: isGuest ? { company, government_id: governmentId } : null,
      notes,
      changes,
    });
  }

  return { items, problems };
}

/** One error for the whole file: the first few problems in the message (so even a plain toast says something), every one in details.rows. */
export function bulkImportRefusal(problems: BulkImportProblem[]): AppError {
  const forbidden = problems.some((p) => p.status === 403);
  const shown = problems
    .slice(0, 3)
    .map((p) => `Row ${p.row} (${p.email || "no address"}): ${p.message}`)
    .join(" ");
  const more = problems.length > 3 ? ` ...and ${problems.length - 3} more.` : "";
  const rowsAffected = new Set(problems.map((p) => p.row)).size;
  return new AppError(
    `${rowsAffected} ${rowsAffected === 1 ? "row needs" : "rows need"} fixing, so nothing was imported. ${shown}${more}`,
    forbidden ? ErrorCodes.AUTH_FORBIDDEN : ErrorCodes.INVALID_INPUT,
    forbidden ? 403 : 400,
    {
      rows: problems.map((p) => ({ row: p.row, email: p.email, message: p.message })),
    },
  );
}
