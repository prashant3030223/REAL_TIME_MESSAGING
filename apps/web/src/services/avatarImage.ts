const MAX_DATA_URL_LENGTH = 24 * 1024;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

export async function createCompressedProfileAvatar(file: File): Promise<string> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") {
    throw new Error("Choose a supported photo file.");
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error("Choose an image smaller than 10 MB.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 100_000_000) {
      throw new Error("This image is too large to use as an avatar.");
    }

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not process this image in your browser.");

    for (const size of [256, 192, 160, 128]) {
      canvas.width = size;
      canvas.height = size;
      const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
      const width = image.naturalWidth * scale;
      const height = image.naturalHeight * scale;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, size, size);
      context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);

      for (const mimeType of ["image/webp", "image/jpeg"]) {
        for (const quality of [0.82, 0.68, 0.54, 0.42]) {
          const blob = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob(resolve, mimeType, quality);
          });
          if (!blob || blob.type !== mimeType) continue;

          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === "string") resolve(reader.result);
              else reject(new Error("Could not read the processed avatar image."));
            };
            reader.onerror = () => reject(reader.error ?? new Error("Could not read the processed avatar image."));
            reader.readAsDataURL(blob);
          });
          if (dataUrl.length <= MAX_DATA_URL_LENGTH) return dataUrl;
        }
      }
    }
    throw new Error("This image could not be compressed enough. Try a smaller photo.");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
