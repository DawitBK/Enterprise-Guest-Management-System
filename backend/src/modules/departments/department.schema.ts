import { z } from 'zod';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

/**
 * Department Validation Schemas
 */
export const createDepartmentSchema = z.object({
  body: z.object({
    name: z.string().min(2, 'Department name must be at least 2 characters long').max(GMS_LIMITS.departmentName, tooLong('Department name', 'departmentName')),
    office_id: z.number().int().positive('Please select a valid office'),
    description: z.string().optional(),
  }),
});

export const updateDepartmentSchema = z.object({
  body: z.object({
    name: z.string().min(2).max(GMS_LIMITS.departmentName, tooLong('Department name', 'departmentName')).optional(),
    description: z.string().optional(),
  }),
});
