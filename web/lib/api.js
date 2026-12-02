// JSON over fetch, with one plain error message whatever went wrong.
const cache = new Map();
export async function get(path, { ttl = 0 } = {}) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const data = await call(path);
  cache.set(path, { at: Date.now(), data });
  return data;
}
export async function post(path, body) {
  return call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
}
async function call(path, opts) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error("Can't reach the Burse server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Something went wrong. Try again in a moment.");
  return data;
}
