/** Files the person attaches: sent as base64, shown as chips (images get a preview). */
export type Attachment = { name: string; mediaType: string; data: string; url?: string };

export function readFiles(files: Iterable<File>): Promise<Attachment[]> {
  return Promise.all(
    [...files].map(
      (f) =>
        new Promise<Attachment>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => {
            const url = String(r.result);
            resolve({ name: f.name || 'pasted.png', mediaType: f.type || 'application/octet-stream', data: url.split(',')[1] ?? '', url: f.type.startsWith('image/') ? url : undefined });
          };
          r.onerror = () => reject(r.error);
          r.readAsDataURL(f);
        }),
    ),
  );
}

export const wire = (a: Attachment[]) => a.map(({ name, mediaType, data }) => ({ name, mediaType, data }));
