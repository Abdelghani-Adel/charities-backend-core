import { z } from 'zod';
import { pageParam, sizeParam } from '../common/paging.js';

export const notificationListSchema = z.object({
  status: z.enum(['unread', 'read']).optional(),
  page: pageParam,
  size: sizeParam,
});
export type NotificationList = z.infer<typeof notificationListSchema>;
