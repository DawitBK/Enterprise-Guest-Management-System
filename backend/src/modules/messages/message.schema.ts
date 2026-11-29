import { z } from 'zod';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

export const postVisitMessageSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/).transform(Number),
  }),
  body: z.object({
    content: z.string().trim().min(1).max(GMS_LIMITS.messageContent, tooLong('Message', 'messageContent')),
  }),
});
