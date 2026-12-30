'use client';

import * as React from 'react';
import { motion } from 'framer-motion';
import { FolderUp, Plus } from 'lucide-react';
import { generateId } from '@/lib/security/random';
import { isPotentiallyDangerousFile, sanitizeFilename } from '@/lib/security/sanitize';
import { Button } from '@/components/ui/button';
import { useLocalShareStore, type SelectedFileItem } from '@/store/useLocalShareStore';

export function DropZone({ compact = false }: { compact?: boolean }) {
  const [dragging, setDragging] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const addSelectedFiles = useLocalShareStore((s) => s.addSelectedFiles);

  const enqueueFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const items: SelectedFileItem[] = Array.from(fileList).map((file) => {
      const sanitizedName = sanitizeFilename(file.name);
      return {
        fileId: generateId(),
        file,
        sanitizedName,
        isExecutableWarning: isPotentiallyDangerousFile(sanitizedName),
      };
    });
    addSelectedFiles(items);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    enqueueFiles(e.dataTransfer.files);
  };

  return (
    <motion.div
      animate={{ scale: dragging ? 1.01 : 1 }}
      transition={{ duration: 0.15 }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setDragging(false);
      }}
      onDrop={handleDrop}
      onClick={() => inputRef.current?.click()}
      className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed transition-colors ${
        compact ? 'p-6' : 'p-10'
      } ${
        dragging
          ? 'border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-500/10'
          : 'border-slate-200 bg-slate-50/60 hover:border-blue-400 hover:bg-blue-50/30 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-blue-500/60'
      }`}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          enqueueFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-100 text-blue-600 transition-transform group-hover:scale-105 dark:bg-blue-500/20 dark:text-blue-400">
        <FolderUp className="h-6 w-6" />
      </div>

      <p className="mt-3 text-sm font-semibold text-slate-900 dark:text-zinc-100">
        {dragging ? 'Drop files to add' : 'Drag & drop files here'}
      </p>
      <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400 text-center">
        Images, videos, PDFs, ZIP archives, or large files — streamed directly over your LAN
      </p>

      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="mt-4"
        onClick={(e) => {
          e.stopPropagation();
          inputRef.current?.click();
        }}
      >
        <Plus className="h-3.5 w-3.5" />
        Choose Files
      </Button>
    </motion.div>
  );
}
