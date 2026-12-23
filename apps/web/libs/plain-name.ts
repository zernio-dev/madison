/** A name as a page shows it: a browser shows many spaces as one. What a person types to confirm is compared in this form. */
export const plainName = (name: string): string => name.normalize('NFC').replace(/\s+/g, ' ').trim();
