// Canonicalization follows the Go example supplied by DSers support
// for requests from DSers to the Channel API.
const encoder = new TextEncoder();

export async function verifyDsersRequest(url, secret) {
  if (!secret) return false;

  const query = new URL(url).search.slice(1);
  const parameters = new Map();
  let signature;
  try {
    for (const field of query.split("&")) {
      if (!field) continue;
      if (field.includes(";")) return false;
      const separator = field.indexOf("=");
      const name = decodeQuery(separator === -1 ? field : field.slice(0, separator));
      const value = decodeQuery(separator === -1 ? "" : field.slice(separator + 1));
      if (name === "sign") {
        if (signature !== undefined) return false;
        signature = value;
      } else if (!parameters.has(name)) {
        parameters.set(name, value);
      }
    }
  } catch {
    return false;
  }

  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;

  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  const signatureBytes = Uint8Array.from(signature.match(/../g), (hex) => Number.parseInt(hex, 16));
  return crypto.subtle.verify("HMAC", key, signatureBytes, encoder.encode(canonicalize(parameters)));
}

export async function signDsersAuthorizationQuery(parameters, secret) {
  // The installation endpoint signs raw values, with only the callback escaped.
  const input = [...parameters.keys()].sort(compareUtf8)
    .map((name) => {
      const value = parameters.get(name);
      return `${name}=${name === "redirect_url" ? encodeQuery(value) : value}`;
    })
    .join("&");

  return signDsersInput(input, secret);
}

async function signDsersInput(input, secret) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(input));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalize(parameters) {
  return [...parameters.keys()].sort(compareUtf8)
    .filter((name) => {
      const value = parameters.get(name);
      return value !== "" && value !== "null";
    })
    .map((name) => `${encodeQuery(name)}=${encodeQuery(parameters.get(name))}`)
    .join("&");

}

function decodeQuery(value) {
  return decodeURIComponent(value.replaceAll("+", " "));
}

function encodeQuery(value) {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    .replaceAll("%20", "+");
}

function compareUtf8(first, second) {
  const left = encoder.encode(first);
  const right = encoder.encode(second);
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
}
