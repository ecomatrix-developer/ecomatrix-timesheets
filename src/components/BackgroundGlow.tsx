/**
 * Abeer, 2026-11-29: "a soft, full-viewport gradient with 2–3 large,
 * blurred 'glow blobs' behind the content, so the glass panels have
 * something to blur." Fixed, negative z-index, never intercepts clicks.
 * Mounted once in layout.tsx — every page's glass panels sit on top of
 * this automatically, no per-page wiring needed.
 */
export default function BackgroundGlow() {
  return (
    <div aria-hidden className="fixed inset-0 -z-10 overflow-hidden pointer-events-none" style={{ background: "var(--bg-gradient)" }}>
      <div className="bg-glow-blob-1 absolute -top-24 -left-24 h-[28rem] w-[28rem] rounded-full" />
      <div className="bg-glow-blob-2 absolute -bottom-24 -right-16 h-[26rem] w-[26rem] rounded-full" />
    </div>
  );
}
