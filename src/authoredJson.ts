// JSON.parse silently keeps the last occurrence of each key. In an authored
// file, reserializing that object would discard the other document or pin.
// First let the native parser verify JSON syntax. Then inspect only object
// keys in a single nonrecursive pass, skipping string values and escapes.
export function parseAuthoredJson(raw: string): unknown {
  const value: unknown = JSON.parse(raw);
  const objects: Set<string>[] = [];
  for (let i = 0; i < raw.length; ++i) {
    if (raw[i] === "{") objects.push(new Set());
    else if (raw[i] === "}") objects.pop();
    else if (raw[i] === '"') {
      const start = ++i;
      let escaped = false;
      while (i < raw.length && raw[i] !== '"') {
        if (raw[i] === "\\") {
          escaped = true;
          i++;
        }
        i++;
      }
      let next = i + 1;
      while (/\s/.test(raw[next] ?? "")) next++;
      if (raw[next] !== ":") continue;
      const key: string = escaped ? JSON.parse(raw.slice(start - 1, i + 1)) : raw.slice(start, i);
      const current = objects[objects.length - 1];
      if (current.has(key)) throw new Error("Duplicate keys found. The stored data is unchanged.");
      current.add(key);
    }
  }
  return value;
}
