/**
 * Page styles for the settings section.
 *
 * Every colour, radius and font comes from the shell's own theme variables
 * rather than from a hard-coded palette, for one reason: a settings page sits
 * *inside* the shell's Settings panel, so a page that invents its own grey reads
 * as a foreign artifact and — on the opposite theme — as an unreadable one.
 *
 * The tokens are **not** all in one namespace, which is easy to get wrong:
 * the semantic colours are `--dsw-alias-*` (defined in the shell's theme
 * stylesheet, light and dark), while the scalars are unprefixed — `--radius-md`,
 * `--radius-lg`, `--radius-2xl`, `--font-mono`. `--dsw-radius-*` and
 * `--dsw-font-mono` do not exist anywhere in the shipped CSS: a `var()` on them
 * resolves to nothing and the property silently falls back to its initial value
 * (radius 0), which looks like a design choice instead of a bug. Only the
 * semantic-colour layer is complete: `bg-layer-1/2`, `border-l2`, `label-*`,
 * `brand-primary` and `state-error-primary` exist; `bg-layer-3/4` and
 * `border-l4` do not, so the badge and the scrollbar thumb are mixed from the
 * label colours with `color-mix` (the shell's own idiom) after a plain fallback.
 *
 * The card frame (18px padding, `radius-2xl`, `border-l2` hairline on
 * `bg-layer-1`) is the same frame `dsh-custom-header` uses, so two plugin pages
 * in the same panel line up.
 *
 * The page is a settings surface: a heading, a few labelled controls, and one
 * demo card. Text styles are therefore limited to label / hint / value / error —
 * there is no "prose" class, and the stylesheet gives a paragraph no room to
 * grow into one.
 *
 * @module dsh-blackhole/client/styles
 */

/** `<style>` id, so a second mount does not stack duplicates. */
const STYLE_ID = 'dsh-blackhole-settings'

const CSS = `
.dsh-bh{
	display:flex;flex-direction:column;gap:14px;
	padding:2px 2px 20px;
	container-type:inline-size;
	font-size:13px;line-height:1.55;
	color:var(--dsw-alias-label-primary);
}

/* ── heading ─────────────────────────────────────────────────────────────── */
.dsh-bh-head{margin:2px 0 2px}
.dsh-bh-overline{font-size:10.5px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--dsw-alias-brand-primary);opacity:.9}
.dsh-bh-title{margin:4px 0 0;font-size:20px;font-weight:700;line-height:1.3;letter-spacing:-.01em;color:var(--dsw-alias-label-primary)}
.dsh-bh-desc{margin:6px 0 0;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary);max-width:56ch}

/* ── cards ───────────────────────────────────────────────────────────────── */
.dsh-bh-card{padding:18px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--radius-2xl,16px);background:var(--dsw-alias-bg-layer-1)}
.dsh-bh-card > .dsh-bh-field:first-child{padding-top:0}
.dsh-bh-card > .dsh-bh-field:last-child{padding-bottom:0}
.dsh-bh-cardHead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 4px}
.dsh-bh-cardTitle{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-bh-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}
.dsh-bh-fieldHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-bh-label{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-bh-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dsh-bh-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-bh-mode{max-width:100%}

/* ── badges, reset buttons, values ───────────────────────────────────────── */
.dsh-bh-badge{padding:1px 6px;border-radius:var(--radius-md,6px);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);background:color-mix(in oklab,var(--dsw-alias-label-secondary) 14%,transparent)}
.dsh-bh-reset{border:0;background:none;padding:0;font:inherit;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dsh-bh-reset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.dsh-bh-reset:disabled{cursor:default}
.dsh-bh-mono{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-bh-dim{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dsh-bh-list{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.dsh-bh-item{display:flex;align-items:center;gap:10px;flex-wrap:wrap}

/* ── demo ────────────────────────────────────────────────────────────────── */
.dsh-bh-panes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:12px}
.dsh-bh-pane{display:flex;flex-direction:column;gap:8px;min-width:0}
.dsh-bh-paneHead{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.dsh-bh-paneName{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-bh-paneMeta{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.dsh-bh-paneMeta b{font-weight:600;color:var(--dsw-alias-brand-primary)}
.dsh-bh-pre{
	margin:0;
	padding:12px;
	border-radius:var(--radius-lg,8px);
	background:var(--dsw-alias-bg-layer-2);
	max-height:300px;
	overflow:auto;
	font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
	font-size:11.5px;
	line-height:1.6;
	white-space:pre-wrap;
	word-break:break-word;
	color:var(--dsw-alias-label-secondary);
	tab-size:2;
}
.dsh-bh-pre::-webkit-scrollbar{width:8px;height:8px}
.dsh-bh-pre::-webkit-scrollbar-thumb{border-radius:999px;background:color-mix(in oklab,var(--dsw-alias-label-tertiary) 30%,transparent)}

/* ── error ───────────────────────────────────────────────────────────────── */
.dsh-bh-error{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 10px;border-radius:var(--radius-lg,8px);border:1px solid var(--dsw-alias-state-error-primary)}
.dsh-bh-msg{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary)}

/* ── narrow containers: the preview panes stack ──────────────────────────── */
@container (max-width:960px){
	.dsh-bh-card{padding:14px;border-radius:var(--radius-xl,14px)}
	.dsh-bh-title{font-size:18px}
	.dsh-bh-panes{grid-template-columns:1fr;gap:12px}
	.dsh-bh-pre{max-height:220px}
}
@container (max-width:480px){
	.dsh-bh-mode{width:100%;grid-auto-columns:minmax(0,1fr)}
	.dsh-bh-mode [role="tab"]{padding:4px 6px;min-height:28px;height:auto;white-space:normal;line-height:1.35}
}
`

/** Mount the stylesheet once; returns a disposer that removes it. */
export function mountStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (document.getElementById(STYLE_ID) !== null) return () => {}
  const element = document.createElement('style')
  element.id = STYLE_ID
  element.textContent = CSS
  document.head.appendChild(element)
  return () => {
    element.remove()
  }
}
