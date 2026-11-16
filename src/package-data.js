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
  // Embedded package assets are already local bytes. Decoding avoids a fetch
  // that the app's self-only connection policy correctly refuses for data URLs.
  if (Object.hasOwn(data.images, path)) {
    const match = /^data:([^;,]+);base64,(.*)$/.exec(data.images[path]);
    if (!match) throw new Error('Invalid packaged asset encoding');
    if (match[1] === 'image/svg+xml') {
      // Only trusted, bundled illustrations take this path. The shared binary
      // store continues to reject imported SVG; portable copies retain pixels.
      const image = new Image(); image.src = data.images[path]; await image.decode();
      if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 4096 || image.naturalHeight > 4096) throw new Error('Packaged illustration exceeds raster bounds');
      const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Packaged illustration conversion failed')), 'image/png'));
    }
    return new Blob([Uint8Array.from(atob(match[2]), char => char.charCodeAt(0))], { type: match[1] });
  }
  const response = await fetch(referenceAsset(path), { credentials: 'omit' });
  if (!response.ok) throw new Error('not found');
  return response.blob();
}

