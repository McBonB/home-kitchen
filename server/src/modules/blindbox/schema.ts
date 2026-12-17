import { z } from 'zod';
import { SLOT_TYPES } from '../../../../shared/constants';

const SLOT_TEMPLATES = {
  MEAT_VEGGIE_SOUP: ['MEAT', 'VEGGIE', 'SOUP'],
  MEAT2_VEGGIE: ['MEAT', 'MEAT', 'VEGGIE'],
} as const;

/** POST /blindbox/draw */
export const drawSchema = z.object({
  mode: z.enum(['RANDOM', 'CLEAR_FRIDGE']).default('RANDOM'),
  slots: z.array(z.enum(SLOT_TYPES)).min(1).max(8).optional(),
  avoidRecentDays: z.number().int().min(0).max(365).default(3),
  lockedDishIds: z.array(z.string().min(1)).max(8).optional(),
}).strict();

export type DrawInput = ReturnType<typeof drawSchema.parse>;
export { SLOT_TEMPLATES };
