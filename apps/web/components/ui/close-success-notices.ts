import { toast } from 'sonner';

/**
 * Closes the green notices that still show: one of the action before would cover the top of a drawer that opens now. A failure stays, and so
 * does a notice with a button: its Undo may be the only way back.
 */
export function closeSuccessNotices() {
  for (const notice of toast.getToasts())
    if ('type' in notice && notice.type === 'success' && !notice.action) toast.dismiss(notice.id);
}
