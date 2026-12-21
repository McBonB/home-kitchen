import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';
import {
  createDish, createRestaurant, deleteDish, deleteRestaurant, listRestaurants, updateDish, updateRestaurant,
  createRecord, deleteRecord, listRecords, updateRecord,
} from './service';
import {
  createDishSchema, createRecordSchema, createRestaurantSchema, listRecordsQuerySchema, listRestaurantsQuerySchema,
  updateDishSchema, updateRecordSchema, updateRestaurantSchema,
} from './schema';

const idParams = z.object({ id: z.string().min(1) });

/** 🍜 出去吃：宝藏餐厅 / 招牌菜 / 自然日外出记录。食客与大厨平等可读写，全部强带 req.auth.kitchenId。 */
export function diningRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  const P = opts.prisma;

  app.get('/dining/restaurants', { preHandler: requireAuth }, async (req) =>
    ok(await listRestaurants(P, req.auth!.kitchenId, listRestaurantsQuerySchema.parse(req.query ?? {}))));

  app.post('/dining/restaurants', { preHandler: requireAuth }, async (req, reply) => {
    reply.status(201);
    return ok(await createRestaurant(P, req.auth!, createRestaurantSchema.parse(req.body ?? {})));
  });

  app.patch('/dining/restaurants/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await updateRestaurant(P, req.auth!, id, updateRestaurantSchema.parse(req.body ?? {})));
  });

  app.delete('/dining/restaurants/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await deleteRestaurant(P, req.auth!, id));
  });

  app.post('/dining/restaurants/:id/dishes', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    reply.status(201);
    return ok(await createDish(P, req.auth!, id, createDishSchema.parse(req.body ?? {})));
  });

  app.patch('/dining/dishes/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await updateDish(P, req.auth!, id, updateDishSchema.parse(req.body ?? {})));
  });

  app.delete('/dining/dishes/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await deleteDish(P, req.auth!, id));
  });

  app.get('/dining/records', { preHandler: requireAuth }, async (req) =>
    ok(await listRecords(P, req.auth!.kitchenId, listRecordsQuerySchema.parse(req.query ?? {}))));

  app.post('/dining/records', { preHandler: requireAuth }, async (req, reply) => {
    reply.status(201);
    return ok(await createRecord(P, req.auth!, createRecordSchema.parse(req.body ?? {})));
  });

  app.patch('/dining/records/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await updateRecord(P, req.auth!, id, updateRecordSchema.parse(req.body ?? {})));
  });

  app.delete('/dining/records/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await deleteRecord(P, req.auth!, id));
  });
}
