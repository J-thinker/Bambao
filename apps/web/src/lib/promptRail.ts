import { type ChatMessage, promptMarks } from "@bambao/protocol";
import { useEffect, useMemo, useState } from "react";
import { defineMessages, useT } from "./i18n.ts";
import { fetchPrompts, useStore } from "./store.ts";

const M = defineMessages({
	zh: { image: "[图片]", file: "[文件] {x}", empty: "（空消息）" },
	en: { image: "[Image]", file: "[File] {x}", empty: "(empty message)" },
});

interface Entry {
	/** Absolute index of the user message in the whole conversation (matches `data-turn-at` in the list). */
	at: number;
	text: string;
	ts?: number;
}

export function usePromptRail(sessionId: string, messages: ChatMessage[], offset: number, scroller: HTMLElement | null) {
	const t = useT(M);
	// Only the latest turns are loaded; the prompts before them come from the server in short, so the rail covers the whole chat.
	const earlier = useStore((s) => s.session?.marks);
	const version = useStore((s) => s.session?.historyVersion);
	const preview = useStore((s) => s.session?.preview);
	const needEarlier = offset > 0;
	useEffect(() => {
		if (needEarlier && !preview) void fetchPrompts(sessionId);
	}, [sessionId, needEarlier, preview, version]);
	const entries = useMemo<Entry[]>(() => {
		const marks = [...(earlier ?? []).filter((p) => p.at < offset), ...promptMarks(messages, offset)];
		return marks.map((p) => {
			const extra = [p.images ? t("image") : "", ...p.files.map((x) => t("file", { x }))].filter(Boolean).join(" ");
			const body = [p.goal ? "/goal" : p.skill !== undefined ? `/skill:${p.skill}` : "", p.text, extra].filter(Boolean).join(" ");
			return { at: p.at, ts: p.ts, text: body || t("empty") };
		});
	}, [earlier, messages, offset, t]);

	const [scrollable, setScrollable] = useState(false);
	const [active, setActive] = useState<number | null>(null);

	// Which prompt the reader is at: the last one whose top has passed a third of the view.
	useEffect(() => {
		if (!scroller) return;
		let frame = 0;
		const measure = () => {
			frame = 0;
			const turns = scroller.querySelectorAll<HTMLElement>("[data-turn-at]");
			// A short visible tail can still have older prompts outside the mounted window.
			setScrollable(scroller.scrollHeight > scroller.clientHeight + 1 || entries.length > turns.length);
			if (!turns.length) return setActive(null);
			const line = scroller.getBoundingClientRect().top + scroller.clientHeight / 3;
			let hit = Number(turns[0]?.dataset.turnAt);
			for (const el of Array.from(turns)) {
				if (el.getBoundingClientRect().top > line) break;
				hit = Number(el.dataset.turnAt);
			}
			// At the very end the last prompt counts even when its answer is too short to push it past the line.
			if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4) hit = Number(turns[turns.length - 1]?.dataset.turnAt);
			setActive(hit);
		};
		const schedule = () => {
			frame ||= requestAnimationFrame(measure);
		};
		// Consecutive remote jumps can land at the same scrollTop, with no scroll event.
		const observer = new ResizeObserver(schedule);
		observer.observe(scroller);
		if (scroller.lastElementChild) observer.observe(scroller.lastElementChild);
		schedule();
		scroller.addEventListener("scroll", schedule, { passive: true });
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
			scroller.removeEventListener("scroll", schedule);
		};
	}, [scroller, entries.length, offset, preview]);

	return { entries, active, preview, scrollable };
}

export type PromptRail = ReturnType<typeof usePromptRail>;
