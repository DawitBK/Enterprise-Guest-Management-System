import { z } from 'zod';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

export const revokeCredentialSchema = z.object({
  params: z.object({
    visitId: z.string().regex(/^\d+$/).transform(Number),
  }),
  body: z.object({
    reason: z.string().max(GMS_LIMITS.credentialReason, tooLong('Reason', 'credentialReason')).optional(),
  }).optional(),
});
