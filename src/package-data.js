const data = typeof document === 'undefined' ? { guide:[],text:{},images:{} } : JSON.parse(document.getElementById('turboui-package').textContent);
let localFiles;
const localUrls = new Map();

export const paletteEvidence = data.privateEntry ? data.paletteEvidence : null;
export const guideSections = data.guide;
export const startupFlow = data.privateEntry ? data.startup : null;

export function packageText(path) {
  if (!Object.hasOwn(data.text, path)) throw new Error('Missing packaged file: ' + path);
  return data.text[path];
}

export function setLocalAssets(files) {
  for (const url of localUrls.values()) URL.revokeObjectURL(url);
  localUrls.clear();
  localFiles = files;
}

export function referenceAsset(path) {
  if (localFiles) {
    const file = localFiles.get(path);
    if (!file) return null;
    if (!localUrls.has(path)) localUrls.set(path, URL.createObjectURL(file));
    return localUrls.get(path);
  }
  if (Object.hasOwn(data.images, path)) return data.images[path];
  return new URL(path, document.baseURI).href;
}

