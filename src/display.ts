// Which X display the visible browser should use on WSL.

/**
 * WSLg serves X11 on ":0" (socket /tmp/.X11-unix/X0). An older VcXsrv setup in ~/.bashrc
 * sets DISPLAY to "<nameserver>:0.0" (here 8.8.8.8:0.0), where no X server answers, so a
 * visible browser would never open. Returns ":0" in that case, otherwise undefined (keep DISPLAY).
 */
export function displayOverride(env: Record<string, string | undefined>, hasWslgX0: boolean): string | undefined {
  if (!hasWslgX0) return undefined;
  const d = env.DISPLAY?.trim();
  if (d && /^:\d+(\.\d+)?$/.test(d)) return undefined;
  return ':0';
}
