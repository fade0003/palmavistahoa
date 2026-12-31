export interface ParsedAddress {
  house: number;
  street: string;
  raw: string;
}

export function parseStreetAddress(address: string): ParsedAddress {
  const raw = address.trim();
  const match = /^(\d+)\s+(.*)$/.exec(raw);
  if (!match) {
    return { house: Number.POSITIVE_INFINITY, street: raw.toLowerCase(), raw };
  }
  return { house: Number(match[1]), street: match[2].trim().toLowerCase(), raw };
}

export function compareAddresses(a: string, b: string): number {
  const left = parseStreetAddress(a);
  const right = parseStreetAddress(b);
  const street = left.street.localeCompare(right.street);
  if (street !== 0) return street;
  if (left.house !== right.house) return left.house - right.house;
  return left.raw.localeCompare(right.raw);
}
