import { Laptop, Monitor, Server, Smartphone, Tablet } from 'lucide-react';
import type { DeviceType } from '@/types';

export function DeviceIcon({
  type,
  className = 'h-5 w-5',
}: {
  type: DeviceType;
  className?: string;
}) {
  switch (type) {
    case 'mobile':
      return <Smartphone className={className} />;
    case 'tablet':
      return <Tablet className={className} />;
    case 'laptop':
      return <Laptop className={className} />;
    case 'server':
      return <Server className={className} />;
    case 'desktop':
    default:
      return <Monitor className={className} />;
  }
}
