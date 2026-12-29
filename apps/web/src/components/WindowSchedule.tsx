import clsx from "clsx";
import { useState } from "react";
import type { AutomationSchedule, WindowSchedule } from "@bambao/protocol";
import { defineMessages, useT } from "../lib/i18n.ts";
import { Field, Input, Select } from "./ui.tsx";

const M = defineMessages({
	zh: { startDate: "开始日期", endDate: "结束日期", from: "时间段起", to: "时间段止", every: "每隔", minute: "分钟", hour: "小时" },
	en: { startDate: "Start date", endDate: "End date", from: "From", to: "To", every: "Every", minute: "minutes", hour: "hours" },
});

const dateInput = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** A new window: the next 30 days, 08:00 to 20:00, every two hours. */
export function newWindow(now = new Date()): WindowSchedule {
	return { type: "window", startDate: dateInput(now), endDate: dateInput(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30)), from: "08:00", to: "20:00", everyMinutes: 120 };
}

/** True once the last day's time window is over. */
export function windowEnded(s: AutomationSchedule, now = Date.now()): boolean {
	return s.type === "window" && new Date(`${s.endDate}T${s.to}`).getTime() < now;
}

/** Weekday switches; all seven on is stored as no list at all, and so is switching the last one off. */
export function DayToggles({ days, names, onChange }: { days: number[] | undefined; names: string[]; onChange: (days: number[] | undefined) => void }) {
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			{names.map((name, d) => {
				const on = !days?.length || days.includes(d);
				return (
					<button
						key={d}
						type="button"
						onClick={() => {
							const current = days?.length ? days : [0, 1, 2, 3, 4, 5, 6];
							const next = current.includes(d) ? current.filter((x) => x !== d) : [...current, d];
							onChange(next.length && next.length < 7 ? [...next].sort() : undefined);
						}}
						className={clsx("size-8 rounded-lg border text-xs transition-colors", on ? "border-ember-500/60 bg-ember-500/10 text-ember-200" : "border-ink-700 text-ink-500 hover:border-ink-500")}
					>
						{name}
					</button>
				);
			})}
		</div>
	);
}

export function WindowFields({ value, dayNames, onChange }: { value: WindowSchedule; dayNames: string[]; onChange: (s: WindowSchedule) => void }) {
	const t = useT(M);
	// Kept in local state so typing "60" minutes does not flip to "1 hour" mid-edit.
	const [unit, setUnit] = useState<"minute" | "hour">(value.everyMinutes % 60 === 0 ? "hour" : "minute");
	const size = unit === "hour" ? 60 : 1;
	const set = (patch: Partial<WindowSchedule>) => onChange({ ...value, ...patch });
	return (
		<div className="space-y-2">
			<div className="grid gap-2 sm:grid-cols-2">
				<Field label={t("startDate")}>
					<Input type="date" value={value.startDate} onChange={(e) => e.target.value && set({ startDate: e.target.value })} />
				</Field>
				<Field label={t("endDate")}>
					<Input type="date" value={value.endDate} min={value.startDate} onChange={(e) => e.target.value && set({ endDate: e.target.value })} />
				</Field>
				<Field label={t("from")}>
					<Input type="time" value={value.from} onChange={(e) => e.target.value && set({ from: e.target.value })} />
				</Field>
				<Field label={t("to")}>
					<Input type="time" value={value.to} onChange={(e) => e.target.value && set({ to: e.target.value })} />
				</Field>
			</div>
			<DayToggles
				days={value.days}
				names={dayNames}
				onChange={(days) => {
					const { days: _drop, ...rest } = value;
					onChange(days ? { ...rest, days } : rest);
				}}
			/>
			<div className="flex flex-wrap items-center gap-2 text-sm text-ink-400">
				{t("every")}
				<Input type="number" min={unit === "hour" ? 1 : 5} max={unit === "hour" ? 24 : 1440} value={value.everyMinutes ? value.everyMinutes / size : ""} onChange={(e) => set({ everyMinutes: Number(e.target.value) * size })} className="w-24" />
				<Select
					value={unit}
					onChange={(e) => {
						const next = e.target.value as "minute" | "hour";
						setUnit(next);
						const count = Math.max(1, Math.round(value.everyMinutes / size) || 1);
						set({ everyMinutes: next === "hour" ? Math.min(count, 24) * 60 : Math.max(count, 5) });
					}}
					className="w-24"
				>
					<option value="minute">{t("minute")}</option>
					<option value="hour">{t("hour")}</option>
				</Select>
			</div>
		</div>
	);
}
