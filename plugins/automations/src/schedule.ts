import type { AutomationSchedule, WindowSchedule } from "@bambao/protocol";

const MIN_INTERVAL = 5;
const MAX_INTERVAL = 7 * 24 * 60;
const MAX_MONTHS = 120;
const MAX_YEARS = 10;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_WINDOW_STEP = 24 * 60;

/** Local midnight of "YYYY-MM-DD", or undefined when there is no such day. */
function localDay(value: string): Date | undefined {
	const m = DATE.exec(value);
	if (!m) return undefined;
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return d.getDate() === Number(m[3]) && d.getMonth() === Number(m[2]) - 1 ? d : undefined;
}

const minuteOfDay = (value: string): number => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const badDays = (days: number[]): boolean => !days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6);

function validateWindow(s: WindowSchedule): string[] {
	const errors: string[] = [];
	const start = localDay(s.startDate);
	const end = localDay(s.endDate);
	if (!start || !end) errors.push("日期格式应为 YYYY-MM-DD");
	else if (end.getTime() < start.getTime()) errors.push("结束日期不能早于开始日期");
	if (!TIME.test(s.from) || !TIME.test(s.to)) errors.push("时间格式应为 HH:MM");
	else if (minuteOfDay(s.to) < minuteOfDay(s.from)) errors.push("时间段不能跨午夜，结束时间需晚于开始时间");
	if (!Number.isInteger(s.everyMinutes) || s.everyMinutes < MIN_INTERVAL || s.everyMinutes > MAX_WINDOW_STEP) errors.push(`间隔需为 ${MIN_INTERVAL} 到 ${MAX_WINDOW_STEP} 分钟的整数`);
	if (s.days && badDays(s.days)) errors.push("星期需为 0（周日）到 6 的数字");
	if (!errors.length && !nextRun(s, new Date(start!.getTime() - 1))) errors.push("日期区间内没有所选的星期");
	return errors;
}

function nextInWindow(s: WindowSchedule, after: Date): Date | undefined {
	const start = localDay(s.startDate);
	const end = localDay(s.endDate);
	if (!start || !end || !TIME.test(s.from) || !TIME.test(s.to) || !(s.everyMinutes > 0)) return undefined;
	const days = s.days?.length ? new Set(s.days) : undefined;
	const [from, to] = [minuteOfDay(s.from), minuteOfDay(s.to)];
	const first = new Date(Math.max(start.getTime(), new Date(after.getFullYear(), after.getMonth(), after.getDate()).getTime()));
	// A week and a day always reaches the next chosen weekday after today.
	for (let i = 0; i <= 8; i++) {
		const day = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
		if (day.getTime() > end.getTime()) return undefined;
		if (days && !days.has(day.getDay())) continue;
		for (let m = from; m <= to; m += s.everyMinutes) {
			// Built from wall-clock parts, so daylight-saving shifts keep the chosen times.
			const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m);
			if (at.getTime() > after.getTime()) return at;
		}
	}
	return undefined;
}

/** Reasons a schedule is unusable; empty when fine. */
export function validateSchedule(s: AutomationSchedule): string[] {
	if (s.type === "window") return validateWindow(s);
	if ((s.type === "interval" || s.type === "calendar") && s.startAt !== undefined && Number.isNaN(Date.parse(s.startAt))) return ["开始时间不合法"];
	if (s.type === "interval") {
		if (!Number.isInteger(s.minutes) || s.minutes < MIN_INTERVAL || s.minutes > MAX_INTERVAL) return [`间隔需为 ${MIN_INTERVAL} 到 ${MAX_INTERVAL} 分钟的整数`];
		return [];
	}
	if (s.type === "calendar") {
		const max = s.unit === "year" ? MAX_YEARS : s.unit === "month" ? MAX_MONTHS : 0;
		if (!max) return ["未知的间隔单位"];
		if (!Number.isInteger(s.every) || s.every < 1 || s.every > max) return [`间隔需为 1 到 ${max} 个${s.unit === "year" ? "年" : "月"}的整数`];
		return [];
	}
	if (s.type === "daily") {
		const errors: string[] = [];
		if (!TIME.test(s.time)) errors.push("时间格式应为 HH:MM");
		if (s.days && (!s.days.length || s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) errors.push("星期需为 0（周日）到 6 的数字");
		return errors;
	}
	if (s.type === "once") return Number.isNaN(Date.parse(s.at)) ? ["执行时间不合法"] : [];
	return ["未知的调度类型"];
}

/** `after` plus whole calendar months, keeping the wall-clock time; a day the target month lacks lands on its last day. */
function addMonths(after: Date, months: number): Date {
	const total = after.getMonth() + months;
	const year = after.getFullYear() + Math.floor(total / 12);
	const month = ((total % 12) + 12) % 12;
	const lastDay = new Date(year, month + 1, 0).getDate();
	return new Date(year, month, Math.min(after.getDate(), lastDay), after.getHours(), after.getMinutes(), after.getSeconds(), after.getMilliseconds());
}

/**
 * The first moment strictly after `after` at which the schedule fires, or undefined when it never will
 * again. Daily schedules use the machine's local time, and walk day by day so daylight-saving shifts
 * land on the right wall-clock time.
 */
export function nextRun(s: AutomationSchedule, after: Date): Date | undefined {
	if (s.type === "interval" || s.type === "calendar") {
		const start = s.startAt ? new Date(s.startAt) : undefined;
		if (start && start.getTime() > after.getTime()) return start;
		if (s.type === "interval") {
			const step = s.minutes * 60_000;
			if (!start) return new Date(after.getTime() + step);
			return new Date(start.getTime() + (Math.floor((after.getTime() - start.getTime()) / step) + 1) * step);
		}
		const months = s.unit === "year" ? s.every * 12 : s.every;
		if (!start) return addMonths(after, months);
		// Always counted from the start, so a 31st stays the 31st after passing a shorter month.
		const elapsed = (after.getFullYear() - start.getFullYear()) * 12 + after.getMonth() - start.getMonth();
		let k = Math.floor(elapsed / months);
		while (addMonths(start, k * months).getTime() <= after.getTime()) k++;
		return addMonths(start, k * months);
	}
	if (s.type === "window") return nextInWindow(s, after);
	if (s.type === "once") {
		const at = new Date(s.at);
		return at.getTime() > after.getTime() ? at : undefined;
	}
	const m = TIME.exec(s.time);
	if (!m) return undefined;
	const [h, min] = [Number(m[1]), Number(m[2])];
	const days = s.days?.length ? new Set(s.days) : undefined;
	for (let i = 0; i <= 8; i++) {
		const d = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, h, min, 0, 0);
		if (d.getTime() > after.getTime() && (!days || days.has(d.getDay()))) return d;
	}
	return undefined;
}

/**
 * When a task that missed its slot (app closed, machine asleep) should catch up. Interval, calendar and window tasks
 * just skip ahead; a daily or one-off task that was due while the app was off runs once on the next start,
 * unless it is more than a day late, in which case running it would surprise the user.
 */
export function catchUpDue(s: AutomationSchedule, due: Date, now: Date): boolean {
	if (s.type === "interval" || s.type === "calendar" || s.type === "window") return false;
	return now.getTime() - due.getTime() <= 24 * 3_600_000;
}

export function describeSchedule(s: AutomationSchedule): string {
	if (s.type === "window") {
		const date = (v: string) => v.split("-").map(Number).join("/");
		const step = s.everyMinutes % 60 === 0 ? `每 ${s.everyMinutes / 60} 小时` : `每 ${s.everyMinutes} 分钟`;
		return `${date(s.startDate)}–${date(s.endDate)} ${weekdays(s.days)} ${s.from}–${s.to} ${step}`;
	}
	if (s.type === "interval") return s.minutes % 60 === 0 ? `每 ${s.minutes / 60} 小时` : `每 ${s.minutes} 分钟`;
	if (s.type === "calendar") return s.unit === "year" ? `每 ${s.every} 年` : `每 ${s.every} 个月`;
	if (s.type === "once") return `一次 ${new Date(s.at).toLocaleString()}`;
	return `${weekdays(s.days)} ${s.time}`;
}

function weekdays(days: number[] | undefined): string {
	const names = ["日", "一", "二", "三", "四", "五", "六"];
	return days?.length && days.length < 7 ? `每周${[...days].sort().map((d) => names[d]).join("、")}` : "每天";
}
