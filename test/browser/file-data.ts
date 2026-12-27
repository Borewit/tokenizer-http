/** File served to the browser */
export const fileData = Uint8Array.from({ length: 100_000 }, (_, index) => index % 251);
