/** Whether a page at this host name is open on the computer that runs Madison (or through a tunnel that looks the same). */
export const isThisComputer = (hostname: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
