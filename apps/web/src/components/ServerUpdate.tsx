import { useCallback, useEffect, useRef, useState } from "react";
import type { ServerUpdateView } from "@bambao/protocol";
import { isDesktopShell, loadMode } from "../lib/backend.ts";
import { defineMessages, useT } from "../lib/i18n.ts";
import { openExternal } from "../lib/links.ts";
import { usePrefs } from "../lib/prefs.ts";
import { useStore } from "../lib/store.ts";
import { checkWebRelease } from "../lib/updater.ts";
import { Row, Section } from "./SettingsView.tsx";
import { Button } from "./ui.tsx";

const M = defineMessages({
	zh: {
		title: "服务端更新",
		label: "更新所连接的服务端",
		hint: "更新会重启服务端，中断进行中的任务。服务端版本：{v}",
		check: "检查更新",
		unmanaged: "服务端版本：{v}。可检查并下载 Web 发行包，下载后需手动换版。Git 部署可设置 BAMBAO_SELF_UPDATE=1 开启自更新。",
		download: "下载 Web 包",
		checking: "正在检查…",
		uptodate: "服务端已是最新版本。",
		available: "服务端有新版本 {v}",
		update: "更新服务端",
		downloading: "正在下载服务端更新… {p}",
		restarting: "下载完成，服务端正在重启，稍候会自动重连…",
		failed: "失败：{e}",
	},
	en: {
		title: "Server update",
		label: "Update the connected server",
		hint: "Updating restarts the server and interrupts running tasks. Server version: {v}",
		check: "Check for updates",
		unmanaged: "Server version: {v}. Check for a Web release and install the download manually. Git checkouts can enable self-updates with BAMBAO_SELF_UPDATE=1.",
		download: "Download Web package",
		checking: "Checking…",
		uptodate: "The server is up to date.",
		available: "Server update {v} is available",
		update: "Update server",
		downloading: "Downloading the server update… {p}",
		restarting: "Downloaded; the server is restarting and this page will reconnect…",
		failed: "Failed: {e}",
	},
});

/** Updates the server this client is connected to, when that is not the app the user is looking at (a remote server, or a browser). */
export function ServerUpdateSection() {
	const t = useT(M);
	const conn = useStore((s) => s.conn);
	const preview = usePrefs((s) => s.previewChannel);
	const hostVersion = useStore((s) => s.hostInfo?.version);
	const [view, setView] = useState<(ServerUpdateView & { downloadUrl?: string }) | null>(null);
	const [installing, setInstalling] = useState(false);
	const alive = useRef(true);
	// The app's own server is updated together with the app, by the row above.
	const ownServer = isDesktopShell() && loadMode() === "local";

	const refresh = useCallback(async () => {
		const client = useStore.getState().client;
		if (!client) return;
		try {
			const v = await client.rpc("server.update.get", {});
			if (alive.current) setView(v);
		} catch {
			// An older server does not know the call; one that is restarting answers again soon.
		}
	}, []);

	useEffect(() => {
		alive.current = true;
		if (!ownServer && conn === "open") void refresh();
		return () => {
			alive.current = false;
		};
	}, [ownServer, conn, refresh]);

	const busy = view?.phase === "checking" || view?.phase === "installing" || installing;
	useEffect(() => {
		if (!busy || ownServer || !view?.managed) return;
		const timer = setInterval(() => void refresh(), 1000);
		return () => clearInterval(timer);
	}, [busy, ownServer, view?.managed, refresh]);

	// The server went away to restart: once it is back, the update is over.
	useEffect(() => {
		if (installing && conn === "open" && view?.phase !== "installing") setInstalling(false);
	}, [installing, conn, view?.phase]);

	if (ownServer || !view) return null;
	const version = view.version ?? hostVersion ?? __APP_VERSION__;
	const call = async (method: "server.update.check" | "server.update.install") => {
		const client = useStore.getState().client;
		if (!client) return;
		try {
			if (!view.managed) {
				setView({ ...view, phase: "checking" });
				const release = await checkWebRelease(version);
				if (alive.current) setView({ ...view, phase: release ? "available" : "uptodate", latest: release?.version, downloadUrl: release?.url });
				return;
			}
			setView(method === "server.update.check" ? await client.rpc(method, { preview }) : await client.rpc(method, {}));
			if (method === "server.update.install") setInstalling(true);
		} catch (e) {
			setView({ ...view, phase: "error", error: e instanceof Error ? e.message : String(e) });
		}
	};
	const pct = view.total ? `${Math.min(100, Math.round((view.received / view.total) * 100))}%` : `${(view.received / 1048576).toFixed(1)} MB`;
	const status =
		view.phase === "checking"
			? t("checking")
			: view.phase === "uptodate"
				? t("uptodate")
				: view.phase === "available"
					? t("available", { v: view.latest ?? "" })
					: view.phase === "installing"
						? view.received > 0 || view.total ? t("downloading", { p: pct }) : t("restarting")
						: view.phase === "error"
							? t("failed", { e: view.error ?? "" })
							: t(view.managed ? "hint" : "unmanaged", { v: version });
	return (
		<Section title={t("title")}>
			<Row label={t("label")} hint={status}>
				{view.phase === "available" ? (
					<Button variant="primary" onClick={() => void (view.downloadUrl ? openExternal(view.downloadUrl) : call("server.update.install"))}>
						{t(view.downloadUrl ? "download" : "update")}
					</Button>
				) : (
					<Button variant="outline" disabled={busy} onClick={() => void call("server.update.check")}>
						{t("check")}
					</Button>
				)}
			</Row>
		</Section>
	);
}
