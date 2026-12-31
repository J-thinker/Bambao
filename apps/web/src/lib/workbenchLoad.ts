import { useEffect, useRef } from "react";
import { useStore } from "./store.ts";

/** Each tree/file has its own keyed pane. Read it on first display (even mid-turn)
 * and after an agent turn may have changed it. Coalesce refreshes while hidden. */
export function useWorkbenchLoad(visible: boolean, load: () => void) {
	const streaming = useStore((s) => s.session?.isStreaming ?? false);
	const wasStreaming = useRef(streaming);
	const dirty = useRef(true);
	useEffect(() => {
		if (wasStreaming.current && !streaming) dirty.current = true;
		wasStreaming.current = streaming;
		if (!visible || !dirty.current) return;
		dirty.current = false;
		load();
	}, [visible, streaming, load]);
}
