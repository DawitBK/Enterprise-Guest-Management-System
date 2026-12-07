import { z } from 'zod';
import { normalizeRoles } from '../../shared/auth/roles';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

/**
 * Older builds of the admin screen filled a missing phone or name with a sentence ("No phone on file") and saved it back on the next edit.
 * Those sentences are not data: they are read as "not provided".
 */
export const PLACEHOLDER_TEXTS = ['No phone on file', 'No name on file', 'No email on file'];
const withoutPlaceholder = (value: unknown) => (typeof value === 'string' && PLACEHOLDER_TEXTS.includes(value.trim()) ? '' : value);

const rolesField = z
  .array(z.string())
  .min(1, 'At least one role is required')
  .superRefine((roles, ctx) => {
    const normalizedRoles = normalizeRoles(roles);
    if (normalizedRoles.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least one valid role is required.',
      });
    }
  });

export const setRolesSchema = z.object({
  body: z.object({
    roles: rolesField
  })
});

export const createUserSchema = z.object({
  body: z.object({
    // full_name: z.string().min(2, 'Name required'),
    full_name: z.string().min(2, 'Name required').max(GMS_LIMITS.fullName, tooLong('Name', 'fullName')).optional().or(z.literal('')),
    email: z.string().email('Invalid email structure').max(GMS_LIMITS.email, tooLong('Email', 'email')),
    phone: z.preprocess(withoutPlaceholder, z.string().min(8, 'Phone number must be at least 8 characters').max(GMS_LIMITS.phone, tooLong('Phone number', 'phone')).optional().or(z.literal(''))),
    password: z.string().min(6, 'Password must be at least 6 characters'),
    roles: rolesField,
    office_id: z.number().int().positive().nullable().optional(),
    department_id: z.number().int().positive().nullable().optional(),
    service_ids: z.array(z.coerce.number().int().nonnegative()).optional(),
    replace_service_assignments: z.boolean().optional(),
    active: z.boolean().optional(),
  })
});

export const updateUserSchema = z.object({
  body: z.object({
    full_name: z.string().min(2, 'Name required').max(GMS_LIMITS.fullName, tooLong('Name', 'fullName')).optional(),
    email: z.string().email('Invalid email structure').max(GMS_LIMITS.email, tooLong('Email', 'email')).optional(),
    phone: z.preprocess(withoutPlaceholder, z.string().min(8, 'Phone number must be at least 8 characters').max(GMS_LIMITS.phone, tooLong('Phone number', 'phone')).optional().or(z.literal(''))),
    password: z.string().min(6, 'Password must be at least 6 characters').optional(),
    roles: rolesField.optional(),
    office_id: z.number().int().positive().nullable().optional(),
    department_id: z.number().int().positive().nullable().optional(),
    service_ids: z.array(z.coerce.number().int().nonnegative()).optional(),
    replace_service_assignments: z.boolean().optional(),
    active: z.boolean().optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  }).refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required',
  }),
});
