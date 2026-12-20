// Types used only on the server.

// A file in memory.
export interface Media {
  buffer: Buffer;
  mime: string;
}

// What an outside service sends back. Its shape is theirs, so code reads it defensively and checks what it needs.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ProviderJson = any;
