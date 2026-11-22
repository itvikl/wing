'use client';

import { useRef, useState } from 'react';
import Image from 'next/image';
import { uploadMedia } from './uploadMedia';
import { isPdfUrl } from '@/lib/files';

export function ImageUploadField({
  label,
  folder,
  value,
  onChange,
  jump,
  allowPdf = false,
}: {
  label: string;
  folder: string;
  value: string;
  onChange: (url: string) => void;
  /** Target id for a preview's Jump (see AdminLocale). */
  jump?: string;
  /** Also take a PDF (an apartment plan as the architect sent it). */
  allowPdf?: boolean;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isPdf = isPdfUrl(value);

  async function handleFile(picked: File) {
    const pdf = picked.type === 'application/pdf' || /\.pdf$/i.test(picked.name);
    if (pdf && !allowPdf) {
      setError('כאן אפשר להעלות רק תמונה (JPG או PNG).');
      return;
    }
    if (!pdf && picked.type && !picked.type.startsWith('image/')) {
      setError(allowPdf ? 'אפשר להעלות תמונה (JPG או PNG) או קובץ PDF.' : 'כאן אפשר להעלות רק תמונה (JPG או PNG).');
      return;
    }
    // The site tells a PDF from a picture by the name's ending, so make sure it
    // has one; and send it as a PDF so the browser opens it rather than downloading.
    const file = pdf
      ? new File([picked], /\.pdf$/i.test(picked.name) ? picked.name : `${picked.name}.pdf`, { type: 'application/pdf' })
      : picked;
    setUploading(true);
    setError(null);
    try {
      onChange(await uploadMedia(folder, file));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ההעלאה נכשלה');
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="rounded-lg" data-jump-target={jump}>
      <span className="block text-sm font-medium text-primary-dark">{label}</span>
      <div className="mt-2 flex items-center gap-4">
        {value && isPdf ? (
          <a
            href={value}
            target="_blank"
            rel="noopener noreferrer"
            title="פתיחת הקובץ"
            className="flex h-20 w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-neutral-200 bg-neutral-100 text-xs font-semibold text-primary-dark hover:bg-neutral-200"
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
              <path d="M14 3v5h5" />
            </svg>
            PDF
          </a>
        ) : value ? (
          <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100">
            <Image src={value} alt="" fill unoptimized className="object-cover" />
          </div>
        ) : (
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg border border-dashed border-neutral-200 text-center text-xs text-neutral-muted">
            {allowPdf ? 'אין קובץ' : 'אין תמונה'}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <input
            ref={inputRef}
            type="file"
            accept={allowPdf ? 'image/*,application/pdf,.pdf' : 'image/*'}
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) handleFile(file);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="rounded-full border border-neutral-200 px-4 py-2 text-sm text-primary-dark transition-colors hover:bg-neutral-100 disabled:opacity-60"
          >
            {uploading ? 'מעלה…' : allowPdf ? 'העלאת תמונה או PDF' : 'העלאת תמונה'}
          </button>
          {value && (
            <button
              type="button"
              onClick={() => onChange('')}
              className="text-xs text-neutral-muted hover:text-red-600"
            >
              הסרה
            </button>
          )}
        </div>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
