import { z } from 'zod';
import { pageParam } from '../common/paging.js';

export const notificationListSchema = z.object({
  status: z.enum(['unread', 'read']).optional(),
  page: pageParam,
});
export type NotificationList = z.infer<typeof notificationListSchema>;
