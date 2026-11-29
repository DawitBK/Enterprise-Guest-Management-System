import { z } from "zod";
import { GMS_LIMITS, tooLong } from "../../core/utils/limits";

const shortString = (label: string, key: "company" | "governmentId" | "emergencyContact" | "phone") =>
  z.string().trim().max(GMS_LIMITS[key], tooLong(label, key)).optional().nullable();

const guestProfileUpdateBodySchema = z.object({
  body: z.object({
    company: shortString('Company', 'company'),
    government_id: shortString('Government ID', 'governmentId'),
    notes: z.string().trim().max(GMS_LIMITS.guestNotes, tooLong('Notes', 'guestNotes')).optional().nullable(),
    emergency_contact_name: shortString('Emergency contact name', 'emergencyContact'),
    emergency_contact_phone: shortString('Emergency contact phone', 'phone'),
    preferred_notification_channel: z.enum(["EMAIL", "SMS", "BOTH"]).optional(),
  }),
});

export const updateOwnGuestProfileSchema = guestProfileUpdateBodySchema;

export const updateManagedGuestProfileSchema = z.object({
  body: guestProfileUpdateBodySchema.shape.body.extend({
    is_vip: z.boolean().optional(),
  }),
});
