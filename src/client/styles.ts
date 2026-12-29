/** Layout and memory inspection styles; the host primitives own control appearance. */

/** `<style>` id, so a second mount does not stack duplicates. */
const STYLE_ID = 'dsh-blackhole-settings'

const CSS = `
.dsh-bh{
	display:flex;flex-direction:column;gap:28px;
	padding:8px 0;
	container-type:inline-size;
	font-size:13px;line-height:1.55;
	color:var(--dsw-alias-label-primary);
}

/* ── heading ─────────────────────────────────────────────────────────────── */
.dsh-bh-head{margin:2px 0 2px}
.dsh-bh-title{margin:0;font-size:18px;font-weight:500;line-height:28px;color:var(--dsw-alias-label-primary)}
.dsh-bh-desc{margin:6px 0 0;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary);max-width:56ch}

/* ── cards ───────────────────────────────────────────────────────────────── */
.dsh-bh-card{padding:16px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.dsh-bh-card > .dsh-bh-field:first-child{padding-top:0}
.dsh-bh-card > .dsh-bh-field:last-child{padding-bottom:0}
.dsh-bh-cardHead{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 4px}
.dsh-bh-cardTitle{margin:0;font-size:13px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.dsh-bh-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}
.dsh-bh-fieldHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-bh-label{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-bh-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.dsh-bh-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-bh-mode{max-width:100%}

/* ── settings form ──────────────────────────────────────────────────────── */
.dsh-bh-settingsFields{display:flex;flex-direction:column;gap:6px;min-width:0;margin:0;padding:0;border:0}
.dsh-bh-fieldGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 16px;min-width:0}
.dsh-bh-fieldGrid > .dsh-bh-field{min-width:0}
.dsh-bh-inputLayout{box-sizing:border-box;width:100%;min-width:0}
.dsh-bh-number{max-width:220px}
.dsh-bh-sessionMenu{width:100%;min-width:0}
.dsh-bh-sessionTrigger{width:100%;justify-content:space-between;text-align:left}
.dsh-bh-modelFields{min-width:0}
.dsh-bh-memoryDetails{min-width:0;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memoryDetails > summary{width:fit-content;font-size:13px;font-weight:500;cursor:pointer;color:var(--dsw-alias-label-primary)}
.dsh-bh-memoryPanel > summary,.dsh-bh-preview > summary{cursor:pointer}
.dsh-bh-preview[open] > summary{margin-bottom:8px}
.dsh-bh-memoryPanel > summary:focus-visible,.dsh-bh-preview > summary:focus-visible,.dsh-bh-memoryDetails > summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:4px}
.dsh-bh-memoryRoute{min-width:0}
.dsh-bh-memoryRoute .dsh-bh-hint{overflow-wrap:anywhere}
.dsh-bh-memoryRoute + .dsh-bh-memoryRoute{padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memoryRouteTitle{margin:0;font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dsh-bh-memoryFallback{display:flex;flex-direction:column;gap:4px;min-width:0;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.dsh-bh-inlineAction{align-self:flex-start;text-align:left}
.dsh-bh-saveMessage{margin-top:8px;overflow-wrap:anywhere}
.dsh-bh-srOnly{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}

/* ── badges, reset buttons, values ───────────────────────────────────────── */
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

/* ── explicit-session memory inspection ─────────────────────────────────── */
.dsh-bh-memoryPanel{--bh-memory-space-tight:4px;--bh-memory-space-inline:8px;--bh-memory-space-field:12px;--bh-memory-space-section:16px;min-width:0;overflow-wrap:anywhere}
.dsh-bh-memoryPanel > .dsh-bh-field{padding-bottom:var(--bh-memory-space-inline)}
.dsh-bh-memoryPanel > .dsh-bh-hint{max-width:75ch}
.dsh-bh-memoryActions{margin-top:var(--bh-memory-space-inline);margin-bottom:var(--bh-memory-space-tight)}
.dsh-bh-memoryFeedback{display:flex;flex-direction:column;gap:var(--bh-memory-space-tight);margin-top:var(--bh-memory-space-inline)}
.dsh-bh-memoryFeedback:empty{display:none}
.dsh-bh-memoryPanel > .dsh-bh-error{margin-top:var(--bh-memory-space-inline)}
.dsh-bh-memorySnapshot{display:flex;flex-direction:column;gap:var(--bh-memory-space-section);min-width:0;margin-top:var(--bh-memory-space-section)}
.dsh-bh-memorySection{display:flex;flex-direction:column;gap:var(--bh-memory-space-inline);min-width:0;padding-top:var(--bh-memory-space-section);border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memorySectionTitle{margin:0;font-size:13px;font-weight:600;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dsh-bh-memorySection > .dsh-bh-cardHead{margin:0}
.dsh-bh-memoryFacts{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:var(--bh-memory-space-tight) var(--bh-memory-space-field);min-width:0;margin:0;font-size:12px;line-height:1.55}
.dsh-bh-memoryFacts dt{min-width:0;color:var(--dsw-alias-label-secondary)}
.dsh-bh-memoryFacts dd{min-width:0;margin:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.dsh-bh-memoryFacts dd.dsh-bh-msg{color:var(--dsw-alias-state-error-primary)}
.dsh-bh-memoryUsage{gap:var(--bh-memory-space-field)}
.dsh-bh-memoryUsage li{display:flex;flex-direction:column;gap:var(--bh-memory-space-tight);min-width:0;font-size:12px}
.dsh-bh-memoryUsage strong{font-weight:500}
.dsh-bh-memoryRecords{display:flex;flex-direction:column;gap:var(--bh-memory-space-field);min-width:0;margin:0;padding:0;list-style:none}
.dsh-bh-memoryRecord{display:flex;flex-direction:column;gap:var(--bh-memory-space-inline);min-width:0;padding-top:var(--bh-memory-space-field);border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-bh-memoryRecord:first-child{padding-top:0;border-top:0}
.dsh-bh-memoryRecordHead{display:flex;align-items:baseline;gap:var(--bh-memory-space-inline);flex-wrap:wrap;min-width:0;font-size:12px}
.dsh-bh-memoryRecordHead strong{font-weight:600}
.dsh-bh-memoryRecordHead .dsh-bh-mono{min-width:0;overflow-wrap:anywhere}
.dsh-bh-memoryContent{min-width:0;max-width:75ch;max-height:18rem;overflow:auto;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary)}
.dsh-bh-memoryRecordFacts{font-size:11.5px}
.dsh-bh-memoryAnchors{min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-bh-memoryAnchors > summary{width:fit-content;cursor:pointer;line-height:1.5}
.dsh-bh-memoryAnchors > summary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:4px}
.dsh-bh-memoryAnchors[open] > summary{margin-bottom:var(--bh-memory-space-inline)}
.dsh-bh-memoryPagination{margin-top:var(--bh-memory-space-tight);justify-content:space-between}
.dsh-bh-memoryPagination > .dsh-bh-hint{min-width:0;flex:1;text-align:center}

/* ── narrow containers: the preview panes stack ──────────────────────────── */
@container (max-width:960px){
	.dsh-bh-card{padding:14px;border-radius:var(--radius-xl,14px)}
	.dsh-bh-title{font-size:18px}
	.dsh-bh-panes{grid-template-columns:1fr;gap:12px}
	.dsh-bh-pre{max-height:220px}
}
@container (max-width:480px){
	.dsh-bh-memoryFacts{grid-template-columns:1fr;gap:var(--bh-memory-space-tight)}
	.dsh-bh-memoryFacts dd{padding-bottom:var(--bh-memory-space-tight)}
	.dsh-bh-memoryPagination > .dsh-bh-hint{order:3;flex-basis:100%;text-align:left}
	.dsh-bh-fieldGrid{grid-template-columns:1fr;gap:0}
	.dsh-bh-number{max-width:none}
	.dsh-bh-actions > button{flex:1;min-width:0}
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
