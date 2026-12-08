import { z } from 'zod';

export const WarehouseSchema = z.object({
  code: z.string().meta({ example: 'DAL' }),
  name: z.string(),
  state: z.string(),
});

export const WarehouseListSchema = z.object({ data: z.array(WarehouseSchema) });
export type WarehouseList = z.infer<typeof WarehouseListSchema>;
