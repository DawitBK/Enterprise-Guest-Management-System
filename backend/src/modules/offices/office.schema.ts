import { z } from 'zod';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';
import { isValidTimeZone } from '../../shared/time/zone';

const timeZoneName = (message = 'Choose a real time zone name such as Etc/GMT-3') => z.string().trim().min(1, 'Please select a valid timezone').max(GMS_LIMITS.timezone, tooLong('Timezone', 'timezone')).refine(isValidTimeZone, { message });

// .trim() first: a name of only spaces is 2+ characters, so it passed .min(2) and was saved (found 2026-12-07 creating a department named "   ").
export const createOfficeSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2, 'Office name must be at least 2 characters long').max(GMS_LIMITS.officeName, tooLong('Office name', 'officeName')),
    address: z.string().trim().min(5, 'Address is too short').max(GMS_LIMITS.officeAddress, tooLong('Address', 'officeAddress')),
    city: z.string().trim().min(2, 'City name is required').max(GMS_LIMITS.city, tooLong('City', 'city')),
    country: z.string().trim().min(2, 'Country is required').max(GMS_LIMITS.country, tooLong('Country', 'country')),
    timezone: timeZoneName(),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  })
});

export const updateOfficeSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(GMS_LIMITS.officeName, tooLong('Office name', 'officeName')).optional(),
    address: z.string().trim().min(5).max(GMS_LIMITS.officeAddress, tooLong('Address', 'officeAddress')).optional(),
    city: z.string().trim().min(2).max(GMS_LIMITS.city, tooLong('City', 'city')).optional(),
    country: z.string().trim().min(2).max(GMS_LIMITS.country, tooLong('Country', 'country')).optional(),
    // Optional, but never blank: a blank zone used to be saved and then read as UTC.
    timezone: timeZoneName().optional(),
    active: z.boolean().optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  }).refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required',
  }),
});
