import { z } from 'zod';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

/**
 * Department Validation Schemas
 */
// .trim() first: a name of only spaces is 2+ characters, so it passed .min(2) and was saved (found 2026-12-07 creating a department named "   ").
export const createDepartmentSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2, 'Department name must be at least 2 characters long').max(GMS_LIMITS.departmentName, tooLong('Department name', 'departmentName')),
    office_id: z.number().int().positive('Please select a valid office'),
    description: z.string().optional(),
  }),
});

export const updateDepartmentSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(GMS_LIMITS.departmentName, tooLong('Department name', 'departmentName')).optional(),
    // Accepted only so that an attempt to MOVE the department can be refused out loud (see DepartmentService.updateDepartment); naming the
    // office it already belongs to is fine. Without this line zod stripped the field and the save answered 200 while changing nothing.
    office_id: z.number().int().positive('Please select a valid office').optional(),
    description: z.string().optional(),
  }),
});
