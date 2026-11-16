// Generated from typed/assets.ts by tools/package-typed.mjs. Edit the typed source.
export function validateAssetBindings(value = {}) {
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).length > 256) throw new Error("Invalid asset bindings");
  for (const [path, ids] of Object.entries(value)) {
    if (path.length > 180 || !/^(assets\/[a-zA-Z0-9_./-]+|font:g-font-[a-z0-9-]+)$/.test(path) || path.includes("..") || !Array.isArray(ids) || !ids.length || ids.length > 30 || ids.some((id) => !/^a-[a-f0-9]{64}$/.test(id))) throw new Error("Invalid asset binding: " + path);
  }
  return JSON.parse(JSON.stringify(value));
}
export function assetDependencies(project) {
  const found = /* @__PURE__ */ new Set();
  function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
      if (["image", "backgroundImage", "thumbnail"].includes(k) && typeof x === "string" && x.startsWith("assets/")) found.add(x);
      if (k === "fontFamily" && typeof x === "string" && x.startsWith("g-font-")) found.add("font:" + x);
      walk(x);
    }
  }
  walk(project.baseline);
  walk(project.working);
  return [...found].sort();
}

