import { z } from 'zod';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

/**
 * Service Validation Schemas
 */
const hostIds = z
  .array(
    z.preprocess((value) => {
      if (typeof value === 'string' && value.trim() !== '') {
        return Number(value);
      }
      return value;
    }, z.number().int().positive())
  )
  .optional()
  .default([]);

// .trim() first: a name of only spaces is 2+ characters, so it passed .min(2) and was saved (found 2026-12-07 creating a department named "   ").
export const createServiceSchema = z.object({
  body: z.object({
    name: z.string()
      .trim()
      .min(2, 'Service name must be at least 2 characters long')
      .max(GMS_LIMITS.serviceName, tooLong('Service name', 'serviceName')),
    duration_minutes: z.number()
      .int('Duration must be a whole number')
      .positive('Duration must be greater than zero')
      .max(480, 'Service duration cannot exceed 8 hours')
      .optional(),
    department_id: z.number().int().positive('Please select a valid department'),
    office_id: z.number().int().positive('Please select a valid office'),
    host_ids: hostIds,
  }),
});

export const updateServiceSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(GMS_LIMITS.serviceName, tooLong('Service name', 'serviceName')).optional(),
    duration_minutes: z.number().int().positive().max(480).optional(),
    department_id: z.number().int().positive().optional(),
    office_id: z.number().int().positive().optional(),
    host_ids: hostIds,
  }).refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required',
  }),
});
