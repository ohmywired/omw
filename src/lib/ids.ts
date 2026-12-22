/** Lower-case Crockford base32: no i, l, o or u, so an ID reads and types without confusion. */
export const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';

/**
 * `length` characters of lower-case Crockford base32 from the system's random source (5 bits each), drawn again while
 * `taken` says the ID is used.
 */
export function shortId(length: number, taken?: (id: string) => boolean): string {
  const bytes = new Uint8Array(length);
  for (;;) {
    crypto.getRandomValues(bytes);
    let id = '';
    // 32 divides 256: the low five bits of a random byte are uniform.
    for (let i = 0; i < length; i++) id += CROCKFORD[bytes[i]! & 31];
    if (!taken?.(id)) return id;
  }
}
