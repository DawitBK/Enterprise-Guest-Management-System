import { z } from 'zod';
import { APPROVAL_DECISION_STATUSES } from '../../shared/domain/status-catalog';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

export const approvalDecisionSchema = z.object({
  params: z.object({
    visitId: z.string().regex(/^\d+$/).transform(Number),
  }),
  body: z.object({
    decision: z.enum(APPROVAL_DECISION_STATUSES),
    reason: z.string().max(GMS_LIMITS.approvalReason, tooLong('Reason', 'approvalReason')).optional(),
  }),
});
