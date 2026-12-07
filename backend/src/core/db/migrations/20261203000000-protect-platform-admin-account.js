'use strict';

/**
 * The platform administrator is invincible (owner requirement, final, 2026-12-03; app side: backend/src/shared/auth/platform-admin.ts).
 *
 * GMS identifies that account only by the reserved email suffix `@platform.invalid`. The application already answers "user not found" to every
 * other administrator and refuses to delete, disable, rename or re-role it from its own services. This is the database repeating the hard part, the way SSO
 * (migration 015) and DMS (20261004000002) do: a row that carries the marker cannot be
 *   - deleted,
 *   - soft-deleted (`deleted_at` set),
 *   - disabled (`status` moved off ACTIVE), or
 *   - renamed away from the marker (`email` changed so that it no longer ends in `@platform.invalid`)
 * by an ordinary statement, whoever sends it (a script, a bad query, a future bug). Every other change to the row (a sign-in stamping `last_seen`, a password
 * change, a profile edit) is untouched.
 *
 * Safe for the live database, which holds real data:
 *  - ADDITIVE and IDEMPOTENT: one function (CREATE OR REPLACE) and one trigger (dropped first), nothing else; no row is read, rewritten or locked beyond
 *    the trigger's own creation (a brief ACCESS EXCLUSIVE lock on `users` while the trigger is attached).
 *  - The trigger fires only for rows that carry the marker (a WHEN clause), so no other account pays anything for it.
 *  - On a database that has no such account (every one today) it can never fire.
 *  - Rollback: `down` drops the trigger and the function and changes nothing else.
 *
 * What it does NOT protect, said plainly: (1) the vault is a session setting, `SET LOCAL gms.platform_vault = 'unlocked'`, which a person with the
 * ability to run SQL as the application's role can issue. It stops an ordinary or accidental statement, not a determined operator with database access
 * (SSO's vault is stronger: it needs a password only the owner knows). (2) The account's `user_roles` rows are not guarded here: signing in rewrites roles in
 * ways this migration cannot see without risking the sign-in; they are guarded in the application (user.service.ts, sso-role-writer.ts).
 */

const FUNCTION_NAME = 'gms_guard_platform_admin';
const TRIGGER_NAME = 'gms_users_guard_platform_admin';
const MARKER = "'%@platform.invalid'";

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE OR REPLACE FUNCTION ${FUNCTION_NAME}() RETURNS trigger AS $fn$
      BEGIN
        -- The vault: the one deliberate way through (a terminal session of the owner's choosing).
        IF current_setting('gms.platform_vault', true) = 'unlocked' THEN
          IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
          RETURN NEW;
        END IF;

        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'This account is protected and cannot be deleted.' USING ERRCODE = '42501';
        END IF;
        IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
          RAISE EXCEPTION 'This account is protected and cannot be removed.' USING ERRCODE = '42501';
        END IF;
        IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status::text <> 'ACTIVE' THEN
          RAISE EXCEPTION 'This account is protected and cannot be disabled.' USING ERRCODE = '42501';
        END IF;
        IF NEW.email NOT ILIKE ${MARKER} THEN
          RAISE EXCEPTION 'This account is protected and cannot be renamed.' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END
      $fn$ LANGUAGE plpgsql;
    `);
    await queryInterface.sequelize.query(`DROP TRIGGER IF EXISTS ${TRIGGER_NAME} ON users;`);
    await queryInterface.sequelize.query(`
      CREATE TRIGGER ${TRIGGER_NAME}
        BEFORE UPDATE OR DELETE ON users
        FOR EACH ROW
        WHEN (OLD.email ILIKE ${MARKER})
        EXECUTE FUNCTION ${FUNCTION_NAME}();
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`DROP TRIGGER IF EXISTS ${TRIGGER_NAME} ON users;`);
    await queryInterface.sequelize.query(`DROP FUNCTION IF EXISTS ${FUNCTION_NAME}();`);
  },
};
