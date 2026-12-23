/**
 * Object URLs of the images this browser tab attached, by message id. They are what this tab can show at once and
 * send again (a message to retry). A self-hosted madison-agentd also keeps the images and the chat shows them from its
 * route after a reload (`stored`); elsewhere the events carry only type and size. They deliberately live (unrevoked)
 * as long as the page does.
 */
const previewsByMessage = new Map<string, string[]>();

export function rememberSentImages({ messageId, previews }: { messageId: string; previews: string[] }): void {
  if (previews.length > 0) previewsByMessage.set(messageId, previews);
}

/** For a message the service refused: its previews will never be shown, so they are released. */
export function forgetSentImages(messageId: string): void {
  for (const preview of previewsByMessage.get(messageId) ?? []) URL.revokeObjectURL(preview);
  previewsByMessage.delete(messageId);
}

/** The images of a sent message again, as files; fewer than it had when another tab, or this one before a reload, sent it. */
export async function sentImageFiles(messageId: string): Promise<File[]> {
  return Promise.all(
    (previewsByMessage.get(messageId) ?? []).map(async (url, index) => {
      const blob = await (await fetch(url)).blob();
      return new File([blob], `image-${index + 1}`, { type: blob.type });
    }),
  );
}

export const sentImagePreviews = (messageId: string): string[] => previewsByMessage.get(messageId) ?? [];
