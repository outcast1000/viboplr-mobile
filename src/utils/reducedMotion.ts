// Copied from ViboPLR src/utils/reducedMotion.ts @ b0749ef0; trimmed for mobile
// (only isReducedMotion: the phone has no in-app motion setting, so the OS
// preference is the whole answer).

/** True when the system asks for reduced motion. */
export function isReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
