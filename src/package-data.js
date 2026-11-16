const data = typeof document === 'undefined' ? { guide:[],text:{},images:{} } : JSON.parse(document.getElementById('turboui-package').textContent);
let localFiles;
let sharedFiles=new Map();const sharedUrls=new Map();
export function setSharedAssets(files){for(const url of sharedUrls.values())URL.revokeObjectURL(url);sharedUrls.clear();sharedFiles=files;}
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
  if(sharedFiles.has(path)){if(!sharedUrls.has(path))sharedUrls.set(path,URL.createObjectURL(sharedFiles.get(path)));return sharedUrls.get(path); }
  if (localFiles) {
    const file = localFiles.get(path);
    if (!file) return null;
    if (!localUrls.has(path)) localUrls.set(path, URL.createObjectURL(file));
    return localUrls.get(path);
  }
  if (Object.hasOwn(data.images, path)) return data.images[path];
  return new URL(path, document.baseURI).href;
}

export async function projectAssetBlob(path, filesOverride) {
  if (filesOverride) { const file=filesOverride.get(path);if(!file)throw new Error('not attached');return file; }
  if (sharedFiles.has(path)) return sharedFiles.get(path);
  if (localFiles) {
    const file = localFiles.get(path);
    if (!file) throw new Error('not attached');
    return file;
  }
  const response = await fetch(referenceAsset(path), { credentials: 'omit' });
  if (!response.ok) throw new Error('not found');
  return response.blob();
}

