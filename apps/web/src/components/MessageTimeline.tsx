import clsx from "clsx";
import type { ChatMessage } from "@bambao/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { defineMessages, useT } from "../lib/i18n.ts";
import { type PromptRail, usePromptRail } from "../lib/promptRail.ts";
import { useIsMobile } from "../lib/viewport.ts";
import { MessageScrubber } from "./MessageScrubber.tsx";

const M = defineMessages({
	zh: { label: "消息导航", nth: "第 {n} 条" },
	en: { label: "Message navigation", nth: "Message {n}" },
});

interface Props {
	sessionId: string;
	messages: ChatMessage[];
	offset: number;
	scroller: HTMLElement | null;
	drawerOpen: boolean;
	scrubbing: { current: boolean };
	onJump: (at: number, mobile?: boolean) => Promise<void>;
}

export function MessageTimeline({ sessionId, messages, offset, scroller, drawerOpen, scrubbing, onJump }: Props) {
	const rail = usePromptRail(sessionId, messages, offset, scroller);
	return (
		<>
			<DesktopTimeline {...rail} onJump={onJump} />
			{scroller && !drawerOpen && !rail.preview && rail.scrollable && rail.entries.length >= 6 && (
				<MessageScrubber {...rail} scroller={scroller} scrubbing={scrubbing} onJump={onJump} />
			)}
		</>
	);
}

/** Gemini/DeepSeek-style rail of ticks on the left of the chat, one per prompt: hover shows what was sent, click jumps there. */
function DesktopTimeline({ entries, active, onJump }: PromptRail & Pick<Props, "onJump">) {
	const t = useT(M);
	// CSS controls visibility from first paint; avoid mounting hundreds of hidden buttons on phones.
	const mobile = useIsMobile();
	const [hover, setHover] = useState<{ at: number; top: number } | null>(null);
	const box = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);

	// Keep the current tick visible when there are more ticks than fit.
	useLayoutEffect(() => {
		const el = list.current?.querySelector<HTMLElement>(`[data-tick="${active}"]`);
		const l = list.current;
		if (!el || !l || l.scrollHeight <= l.clientHeight) return;
		const top = el.offsetTop - l.clientHeight / 2 + el.offsetHeight / 2;
		l.scrollTo({ top, behavior: "smooth" });
	}, [active, mobile]);

	if (mobile || entries.length < 2) return null;
	const shown = hover ? entries.find((e) => e.at === hover.at) : undefined;
	const nth = shown ? entries.indexOf(shown) + 1 : 0;

	return (
		<div ref={box} className="group/rail absolute top-1/2 left-0 z-[6] -translate-y-1/2 max-md:hidden" onMouseLeave={() => setHover(null)}>
			<nav aria-label={t("label")} ref={list} className="flex max-h-[min(60vh,28rem)] flex-col overflow-y-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
				{entries.map((e) => {
					const on = e.at === active;
					const hot = e.at === hover?.at;
					return (
						<button
							key={e.at}
							type="button"
							data-tick={e.at}
							aria-label={e.text}
							aria-current={on ? "location" : undefined}
							onClick={() => onJump(e.at)}
							onMouseEnter={(ev) => {
								const b = box.current?.getBoundingClientRect();
								const r = ev.currentTarget.getBoundingClientRect();
								if (b) setHover({ at: e.at, top: r.top - b.top + r.height / 2 });
							}}
							onFocus={(ev) => {
								const b = box.current?.getBoundingClientRect();
								const r = ev.currentTarget.getBoundingClientRect();
								if (b) setHover({ at: e.at, top: r.top - b.top + r.height / 2 });
							}}
							onBlur={() => setHover(null)}
							// 20px wide at the very left edge: it always fits in the column's own side padding, so it never covers the text.
							className="flex h-3.5 w-5 shrink-0 items-center rounded-sm pl-1.5 outline-none focus-visible:ring-1 focus-visible:ring-ember-400/60"
						>
							<span
								className={clsx(
									"block h-[2px] rounded-full transition-[width,background-color] duration-150",
									hot ? "w-3.5 bg-ember-400" : on ? "w-3 bg-ink-200" : "w-2 bg-ink-500 group-hover/rail:w-2.5 group-hover/rail:bg-ink-400",
								)}
							/>
						</button>
					);
				})}
			</nav>
			{shown && hover && (
				<div
					role="tooltip"
					style={{ top: hover.top }}
					className="pointer-events-none absolute left-7 z-20 w-72 -translate-y-1/2 animate-fade rounded-xl border border-ink-700 bg-pop px-3 py-2 shadow-[0_4px_20px_rgb(0_0_0/0.22)]"
				>
					<div className="mb-0.5 text-xs text-ink-500">{t("nth", { n: nth })}</div>
					<div className="line-clamp-4 text-sm text-ink-100 [overflow-wrap:anywhere]">{shown.text}</div>
				</div>
			)}
		</div>
	);
}
