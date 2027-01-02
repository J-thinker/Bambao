import clsx from "clsx";
import { LoaderCircle } from "lucide-react";
import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { EDGE_START_MIN } from "../lib/drawerGesture.ts";
import { haptic } from "../lib/haptics.ts";
import { defineMessages, relativeTime, useT } from "../lib/i18n.ts";
import { usePrefs } from "../lib/prefs.ts";
import type { PromptRail } from "../lib/promptRail.ts";
import { HOLD_MS, indexAt, scrubAxis, tickCount, tickY } from "../lib/railGeometry.ts";

const M = defineMessages({
	zh: { label: "消息导航", position: "第 {n} / 共 {total} 条" },
	en: { label: "Message navigation", position: "Message {n} of {total}" },
});

interface Props extends PromptRail {
	scroller: HTMLElement;
	scrubbing: { current: boolean };
	onJump: (at: number, mobile: boolean) => Promise<void>;
}

interface Drag {
	id: number;
	x: number;
	y: number;
	box: DOMRect;
	timer: number;
	lastTap: number;
	index: number | null;
	entries: PromptRail["entries"];
	horizontal?: { node: Element; left: number };
}

export function MessageScrubber({ entries, active, scroller, scrubbing, onJump }: Props) {
	const t = useT(M);
	const lang = usePrefs((s) => s.lang);
	const track = useRef<HTMLDivElement>(null);
	const drag = useRef<Drag | null>(null);
	const [height, setHeight] = useState(0);
	const [lit, setLit] = useState(false);
	const [pending, setPending] = useState(false);
	const [preview, setPreview] = useState<{ index: number; entries: PromptRail["entries"]; y: number } | null>(null);

	useEffect(() => {
		const el = track.current!;
		const observer = new ResizeObserver(() => setHeight(el.clientHeight));
		observer.observe(el);
		let fade = 0;
		const show = () => {
			if (!el.clientHeight) return;
			setLit(true);
			clearTimeout(fade);
			fade = window.setTimeout(() => setLit(false), 1500);
		};
		show();
		scroller.addEventListener("scroll", show, { passive: true });
		return () => {
			observer.disconnect();
			scroller.removeEventListener("scroll", show);
			clearTimeout(fade);
			clearTimeout(drag.current?.timer);
			drag.current = null;
			scrubbing.current = false;
		};
	}, [scroller, scrubbing]);

	// Snapshot the entries at press time: a streaming turn or a late marks response must not move the target.
	const select = (d: Drag, y: number, release = false) => {
		const index = indexAt(y - d.box.top, d.box.height, d.entries.length);
		if (d.index === null) {
			clearTimeout(d.timer);
			track.current?.setPointerCapture(d.id);
		}
		if (!release && (d.index === null || (index !== d.index && performance.now() - d.lastTap >= 50))) {
			haptic("tap");
			d.lastTap = performance.now();
		}
		d.index = index;
		setPreview({ entries: d.entries, index, y: y - d.box.top });
	};
	const down = (e: PointerEvent<HTMLDivElement>) => {
		if (!e.isPrimary || e.button !== 0 || pending || drag.current) return;
		const d: Drag = { id: e.pointerId, x: e.clientX, y: e.clientY, box: e.currentTarget.getBoundingClientRect(), timer: 0, lastTap: 0, index: null, entries };
		drag.current = d;
		scrubbing.current = true;
		d.timer = window.setTimeout(() => select(d, d.y), HOLD_MS);
	};
	const cancel = () => {
		clearTimeout(drag.current?.timer);
		drag.current = null;
		scrubbing.current = false;
		setPreview(null);
	};
	const move = (e: PointerEvent<HTMLDivElement>) => {
		const d = drag.current;
		if (!d || d.id !== e.pointerId) return;
		const dx = e.clientX - d.x;
		if (d.index === null && !d.horizontal) {
			const axis = scrubAxis(dx, e.clientY - d.y);
			if (axis === "wait") return;
			if (axis === "cancel") {
				clearTimeout(d.timer);
				// A sibling overlay cannot pass a native swipe through. Pan the underlying code block/rail instead.
				const node = document.elementsFromPoint(d.x, d.y).find((el) => scroller.contains(el) && el.scrollWidth > el.clientWidth + 2 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX));
				if (!node) return cancel();
				d.horizontal = { node, left: node.scrollLeft };
			}
		}
		if (d.horizontal) {
			d.horizontal.node.scrollLeft = d.horizontal.left - dx;
			return;
		}
		select(d, e.clientY);
	};
	const jump = (at: number) => {
		setPending(true);
		void onJump(at, true).finally(() => {
			if (!track.current) return;
			scrubbing.current = false;
			setPending(false);
			setPreview(null);
		});
	};
	const up = (e: PointerEvent<HTMLDivElement>) => {
		const d = drag.current;
		if (!d || d.id !== e.pointerId) return;
		if (d.index === null) return cancel();
		select(d, e.clientY, true);
		drag.current = null;
		// No scrolling, prefetching or RPC before release. Hold the selected mark during remote paging.
		jump(d.entries[d.index]!.at);
	};
	const abort = (e: PointerEvent) => {
		if (drag.current?.id === e.pointerId) cancel();
	};
	const marks = preview?.entries ?? entries;
	const index = preview?.index ?? marks.findIndex((entry) => entry.at === active);
	const selected = marks[index];
	const count = tickCount(marks.length, height);
	const merged = count < marks.length;
	const ticks = useMemo(() => Array.from({ length: count }, (_, i) => (
		<span key={i} className={clsx("absolute right-0 h-px rounded-full bg-ink-400", merged ? "w-2" : "w-1.5")} style={{ top: `${tickY(i, count) * 100}%` }} />
	)), [count, merged]);
	const date = preview && selected?.ts ? new Date(selected.ts) : null;
	const keyDown = (e: KeyboardEvent) => {
		const target = e.key === "Home" ? 0 : e.key === "End" ? marks.length - 1 : e.key === "ArrowUp" ? index - 1 : e.key === "ArrowDown" ? index + 1 : null;
		if (target === null) return;
		e.preventDefault();
		if (pending || drag.current || e.repeat || !marks[target]) return;
		setPreview({ index: target, entries: marks, y: tickY(target, marks.length) * height });
		jump(marks[target].at);
	};
	return (
		<div
			ref={track}
			role="slider"
			tabIndex={0}
			aria-label={t("label")}
			aria-orientation="vertical"
			aria-valuemin={1}
			aria-valuemax={marks.length}
			aria-valuenow={Math.max(1, index + 1)}
			aria-valuetext={selected?.text}
			aria-busy={pending}
			onKeyDown={keyDown}
			className="prompt-scrubber absolute inset-y-4 z-[6] w-[24px] touch-none select-none [-webkit-touch-callout:none] md:hidden"
			style={{ right: EDGE_START_MIN }}
			onContextMenu={(e) => e.preventDefault()}
			onPointerDown={down}
			onPointerMove={move}
			onPointerUp={up}
			onPointerCancel={abort}
			onLostPointerCapture={abort}
			onPointerLeave={(e) => { if (e.pointerType === "mouse" && drag.current?.index === null) abort(e); }}
		>
			<div className={clsx("pointer-events-none absolute inset-y-0 -right-3.5 w-[3px] rounded-full bg-ink-500/25 transition-opacity", preview ? "opacity-100" : lit ? "opacity-75" : "opacity-25")}>
				{ticks}
				{selected && <span className="absolute right-0 h-1 w-3.5 -translate-y-1/2 rounded-full bg-ember-400" style={{ top: `${tickY(index, marks.length) * 100}%` }} />}
			</div>
			{preview && selected && (
				<div role="tooltip" style={{ top: `clamp(3rem, ${preview.y}px, 100% - 3rem)` }} className="pointer-events-none absolute right-10 w-72 max-w-[calc(100vw-5rem)] -translate-y-1/2 animate-fade rounded-xl border border-ink-700 bg-pop px-3 py-2 shadow-lg">
					<div className="mb-1 flex items-center gap-2 text-xs text-ink-400">
						{t("position", { n: index + 1, total: marks.length })}
						{date && Number.isFinite(date.getTime()) && <span>{relativeTime(date.toISOString(), lang)}</span>}
						{pending && <LoaderCircle className="size-3 animate-spin" />}
					</div>
					<div className="line-clamp-3 text-sm text-ink-100 [overflow-wrap:anywhere]">{selected.text}</div>
				</div>
			)}
		</div>
	);
}
