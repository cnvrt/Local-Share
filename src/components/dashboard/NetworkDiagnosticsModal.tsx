'use client';

import { AlertTriangle, CheckCircle2, Network, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { refreshNetworkInfo } from '@/hooks/useLocalShareEngine';
import { useLocalShareStore } from '@/store/useLocalShareStore';

export function NetworkDiagnosticsModal() {
  const open = useLocalShareStore((s) => s.diagnosticsModalOpen);
  const setOpen = useLocalShareStore((s) => s.setDiagnosticsModalOpen);
  const networkInfo = useLocalShareStore((s) => s.networkInfo);
  const serverMode = useLocalShareStore((s) => s.serverMode);
  const activeRoomId = useLocalShareStore((s) => s.activeRoomId);
  const pushToast = useLocalShareStore((s) => s.pushToast);

  const selectInterface = async (address: string) => {
    try {
      const res = await fetch('/api/network/interface', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address }),
      });
      if (!res.ok) throw new Error('Failed to switch interface');
      await refreshNetworkInfo();
      pushToast({
        title: 'Active LAN Interface Updated',
        description: `Host URL is now http://${address}:${networkInfo?.port ?? 3000}`,
        variant: 'success',
      });
    } catch {
      pushToast({
        title: 'Failed to switch interface',
        variant: 'error',
      });
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title="LAN Network Diagnostics"
      description="Inspect active network adapters, mDNS discovery, subnet reachability, and firewall rules."
      className="max-w-2xl"
    >
      {!networkInfo ? (
        <p className="text-sm text-slate-500">Loading network diagnostics…</p>
      ) : (
        <div className="space-y-5 text-sm">
          {networkInfo.warnings.length > 0 ? (
            <div className="space-y-2">
              {networkInfo.warnings.map((w, idx) => (
                <div
                  key={idx}
                  className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                Network health looks good. Ethernet and Wi-Fi devices on the same router can
                connect via <strong>{networkInfo.activeLanUrl}</strong>.
              </span>
            </div>
          )}

          {serverMode === 'vercel-cloud' ? (
            <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-xs text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200">
              <p className="font-semibold text-sm">Cloud P2P Signaling Mode</p>
              <p>
                Devices on the same router/public IP automatically join the same discovery
                room (<code className="font-mono">{activeRoomId ?? networkInfo.roomId}</code>).
                Files stream directly browser-to-browser via WebRTC DataChannels without
                uploading to Vercel.
              </p>
              <p>
                For 100% offline LAN HTTP streaming (multi-GB zero-RAM live pipes &amp;
                mDNS), run LocalShare locally with <code>npm run start</code>.
              </p>
            </div>
          ) : (
            <div>
              <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                <Network className="h-3.5 w-3.5" />
                Host Network Interfaces
              </h4>
              <div className="space-y-2">
                {networkInfo.interfaces.map((iface) => (
                  <div
                    key={`${iface.name}-${iface.address}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-950"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-900 dark:text-zinc-100">
                          {iface.name}
                        </span>
                        {iface.isPreferred ? (
                          <Badge variant="success">Active</Badge>
                        ) : null}
                        {iface.isVirtual ? (
                          <Badge variant="warning">Virtual Adapter</Badge>
                        ) : (
                          <Badge variant="primary">Physical LAN</Badge>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                        {iface.url} · Netmask {iface.netmask}
                      </p>
                    </div>

                    {!iface.isPreferred ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => selectInterface(iface.address)}
                      >
                        Use This Adapter
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 p-3.5 dark:border-zinc-800">
            <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
              <ShieldAlert className="h-3.5 w-3.5" />
              If Devices Cannot See Each Other
            </h4>
            <ul className="space-y-1.5 text-xs text-slate-600 dark:text-zinc-300 list-disc pl-4">
              <li>
                <strong>AP / Client Isolation & Guest Wi-Fi:</strong> Disable “AP Isolation”
                or “Guest Network” in your router settings so Wi-Fi and Ethernet clients can
                reach each other.
              </li>
              <li>
                <strong>VLAN / Subnet Mismatch:</strong> Ensure both devices are on the
                same subnet (your client IP: <code>{networkInfo.clientIp}</code>).
              </li>
              <li>
                <strong>VPN Active:</strong> Pause WireGuard/Tailscale/corporate VPNs on
                either device if LAN traffic is routed into a tunnel.
              </li>
              <li>
                <strong>Windows Firewall:</strong> Run as Administrator:
                <code className="mt-1 block rounded bg-slate-100 p-1.5 text-[11px] dark:bg-zinc-950 break-all">
                  {networkInfo.firewallTips.windows}
                </code>
              </li>
              <li>
                <strong>Linux UFW:</strong>{' '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] dark:bg-zinc-950">
                  {networkInfo.firewallTips.linux}
                </code>
              </li>
            </ul>
          </div>
        </div>
      )}
    </Dialog>
  );
}
