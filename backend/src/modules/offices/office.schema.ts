import { z } from 'zod';
import { GMS_LIMITS, tooLong } from '../../core/utils/limits';

export const createOfficeSchema = z.object({
  body: z.object({
    name: z.string().min(2, 'Office name must be at least 2 characters long').max(GMS_LIMITS.officeName, tooLong('Office name', 'officeName')),
    address: z.string().min(5, 'Address is too short').max(GMS_LIMITS.officeAddress, tooLong('Address', 'officeAddress')),
    city: z.string().min(2, 'City name is required').max(GMS_LIMITS.city, tooLong('City', 'city')),
    country: z.string().min(2, 'Country is required').max(GMS_LIMITS.country, tooLong('Country', 'country')),
    timezone: z.string().min(1, 'Please select a valid timezone').max(GMS_LIMITS.timezone, tooLong('Timezone', 'timezone')),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  })
});

export const updateOfficeSchema = z.object({
  body: z.object({
    name: z.string().min(2).max(GMS_LIMITS.officeName, tooLong('Office name', 'officeName')).optional(),
    address: z.string().min(5).max(GMS_LIMITS.officeAddress, tooLong('Address', 'officeAddress')).optional(),
    city: z.string().min(2).max(GMS_LIMITS.city, tooLong('City', 'city')).optional(),
    country: z.string().min(2).max(GMS_LIMITS.country, tooLong('Country', 'country')).optional(),
    timezone: z.string().max(GMS_LIMITS.timezone, tooLong('Timezone', 'timezone')).optional(),
    active: z.boolean().optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  }).refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required',
  }),
});
