'use client';

import {
  AlertTriangle,
  Archive,
  File as FileIcon,
  FileCode,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Trash2,
  X,
} from 'lucide-react';
import { formatBytes, getFileCategory } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useLocalShareStore } from '@/store/useLocalShareStore';

function CategoryIcon({ name, mime }: { name: string; mime: string }) {
  const cat = getFileCategory(name, mime);
  switch (cat) {
    case 'image':
      return <ImageIcon className="h-4 w-4 text-pink-500" />;
    case 'video':
      return <Film className="h-4 w-4 text-purple-500" />;
    case 'audio':
      return <Music className="h-4 w-4 text-amber-500" />;
    case 'archive':
      return <Archive className="h-4 w-4 text-orange-500" />;
    case 'code':
      return <FileCode className="h-4 w-4 text-sky-500" />;
    case 'pdf':
    case 'document':
      return <FileText className="h-4 w-4 text-blue-500" />;
    default:
      return <FileIcon className="h-4 w-4 text-slate-500" />;
  }
}

export function SelectedFilesList() {
  const selectedFiles = useLocalShareStore((s) => s.selectedFiles);
  const removeSelectedFile = useLocalShareStore((s) => s.removeSelectedFile);
  const clearSelectedFiles = useLocalShareStore((s) => s.clearSelectedFiles);

  if (selectedFiles.length === 0) return null;

  const totalSize = selectedFiles.reduce((acc, f) => acc + f.file.size, 0);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
          {selectedFiles.length} file{selectedFiles.length > 1 ? 's' : ''} selected ·{' '}
          <span className="tabular-nums font-semibold text-slate-700 dark:text-zinc-200">
            {formatBytes(totalSize)}
          </span>
        </p>
        <Button variant="ghost" size="sm" onClick={clearSelectedFiles} className="h-7 text-xs">
          <Trash2 className="h-3.5 w-3.5" />
          Clear all
        </Button>
      </div>

      <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
        {selectedFiles.map((item) => (
          <div
            key={item.fileId}
            className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-zinc-800">
                <CategoryIcon name={item.sanitizedName} mime={item.file.type} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-medium text-slate-900 dark:text-zinc-100">
                    {item.sanitizedName}
                  </p>
                  {item.isExecutableWarning ? (
                    <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                      <AlertTriangle className="h-2.5 w-2.5" />
                      Executable
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                  {formatBytes(item.file.size)}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => removeSelectedFile(item.fileId)}
              aria-label={`Remove ${item.sanitizedName}`}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
