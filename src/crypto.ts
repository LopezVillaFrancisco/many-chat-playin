const enc = new TextEncoder();

export async function hmacHex(secret: string, data: string | ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, typeof data === "string" ? enc.encode(data) : data);
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Compara sin revelar, por el tiempo que tarda, en qué letra difieren.
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Meta firma cada aviso con la clave de la app: "sha256=<hex>" sobre el cuerpo tal como llegó.
export async function validSignature(secret: string, body: ArrayBuffer, header: string | null): Promise<boolean> {
  if (!secret || !header) return false;
  return sameText(header, `sha256=${await hmacHex(secret, body)}`);
}
