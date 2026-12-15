import { useEffect, useState } from 'react';

export default function XunxingImagePreview({ image, name }: { image: Blob; name: string }) {
  const [url, setURL] = useState('');
  useEffect(() => {
    if (typeof URL.createObjectURL !== 'function') {
      return;
    }
    const next = URL.createObjectURL(image);
    setURL(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  return url ? <img src={url} alt={name} /> : null;
}
