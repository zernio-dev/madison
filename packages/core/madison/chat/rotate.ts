/**
 * The last event of a chat stream that the server ends on purpose: the page connects again at once, without showing a dropped
 * connection. `after` is the last event that the stream sent, for the page to go on from. For the browser too: no import here.
 */
export const ROTATE_EVENT = 'rotate';

/** It starts with a blank line, so a message cut in the middle is ended first: the browser drops it and gets it again. */
export const rotateSse = (data: { after?: number } = {}): string => `\n\nevent: ${ROTATE_EVENT}\ndata: ${JSON.stringify(data)}\n\n`;
