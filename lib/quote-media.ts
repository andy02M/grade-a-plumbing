export const MAX_QUOTE_FILES = 5;
export const MAX_QUOTE_MEDIA_BYTES = 4 * 1024 * 1024;
export const QUOTE_MEDIA_HELP = "Optional. Up to 5 photos or short videos, 4 MB total. JPG, PNG, WebP, HEIC, MP4, MOV or WebM.";
export const quoteMediaTypes: Record<string, string[]> = {
  jpg: ["image/jpeg"], jpeg: ["image/jpeg"], png: ["image/png"], webp: ["image/webp"],
  heic: ["image/heic", "image/heif"], heif: ["image/heif", "image/heic"],
  mp4: ["video/mp4"], mov: ["video/quicktime"], webm: ["video/webm"],
};
export const QUOTE_MEDIA_ACCEPT = Object.entries(quoteMediaTypes)
  .flatMap(([extension, types]) => ["." + extension, ...types]).join(",");

export function validateQuoteMedia(files: { name: string; size: number; type: string }[]) {
  if (files.length > MAX_QUOTE_FILES) return "Please attach no more than 5 photos or videos.";
  if (files.reduce((total, file) => total + file.size, 0) > MAX_QUOTE_MEDIA_BYTES) {
    return "Your attachments exceed 4 MB total. Choose smaller photos or a shorter video.";
  }
  for (const file of files) {
    if (!file.size) return "An attachment is empty. Please remove it or choose another file.";
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const types = quoteMediaTypes[extension];
    if (!types || (file.type && !types.includes(file.type.toLowerCase()))) {
      return "Please choose JPG, PNG, WebP, HEIC, MP4, MOV or WebM files.";
    }
  }
  return null;
}

